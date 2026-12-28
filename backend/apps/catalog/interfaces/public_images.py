"""Fotos del catálogo para la tienda pública.

Las fotos subidas desde el panel se guardan en la base como texto
``data:image/...;base64``. Enviarlas dentro de la lista de productos la hacía
pesar decenas de MB. Para visitantes anónimos se reemplaza cada una por una URL
que entrega una copia WebP liviana y cacheable. El dato original no se modifica,
y el panel (autenticado) lo sigue recibiendo tal cual, para que al guardar no se
sobrescriba la foto con la URL.
"""
import base64
import hashlib
import io
import re

from django.core.cache import cache
from django.http import Http404, HttpResponse
from django.urls import reverse
from PIL import Image
from rest_framework import permissions
from rest_framework.views import APIView

from ..infrastructure.models import Category, Product, ProductImage, ProductVariant, ProductVariantImage

MAX_SIDE = 1200
RASTER_DATA_URL = re.compile(r"^data:image/(png|jpe?g|webp);base64,", re.IGNORECASE)
SOURCES = {
    "category": (Category, "image_url"),
    "product": (Product, "image_url"),
    "product-image": (ProductImage, "image"),
    "variant": (ProductVariant, "image_url"),
    "variant-image": (ProductVariantImage, "image"),
}


def public_image_url(value, kind, pk):
    """URL liviana si ``value`` es una foto incrustada; si no, el valor igual."""
    if not value or not RASTER_DATA_URL.match(value):
        return value
    # La versión cambia cuando cambia la foto, así el navegador puede guardarla.
    version = hashlib.md5(value.encode(), usedforsecurity=False).hexdigest()[:12]
    return f"{reverse('public-catalog-image', args=(kind, pk))}?v={version}"


def externalize_product_images(data):
    data["image_url"] = public_image_url(data.get("image_url"), "product", data["id"])
    for image in data.get("images") or []:
        image["image"] = public_image_url(image.get("image"), "product-image", image["id"])
    for variant in data.get("variants") or []:
        variant["image_url"] = public_image_url(variant.get("image_url"), "variant", variant["id"])
        for image in variant.get("images") or []:
            image["image"] = public_image_url(image.get("image"), "variant-image", image["id"])
    return data


class PublicCatalogImageView(APIView):
    authentication_classes = ()
    permission_classes = (permissions.AllowAny,)
    # Una página del catálogo pide muchas fotos: el límite anónimo las cortaría.
    throttle_classes = ()

    def get(self, request, kind, pk):
        if kind not in SOURCES:
            raise Http404
        model, field = SOURCES[kind]
        value = model.objects.filter(pk=pk).values_list(field, flat=True).first()
        if not value or not RASTER_DATA_URL.match(value):
            raise Http404

        key = "catalog-image:" + hashlib.md5(value.encode(), usedforsecurity=False).hexdigest()
        content = cache.get(key)
        if content is None:
            try:
                image = Image.open(io.BytesIO(base64.b64decode(value.split(",", 1)[1])))
                image = image.convert("RGBA")
                image.thumbnail((MAX_SIDE, MAX_SIDE))
                buffer = io.BytesIO()
                image.save(buffer, "WEBP", quality=85)
            except (ValueError, OSError) as exc:
                raise Http404 from exc
            content = buffer.getvalue()
            cache.set(key, content, 60 * 60 * 24)

        response = HttpResponse(content, content_type="image/webp")
        response["Cache-Control"] = "public, max-age=31536000, immutable"
        return response
