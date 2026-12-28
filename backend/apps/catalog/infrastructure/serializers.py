from decimal import Decimal

from django.db import transaction
from django.db.models import Avg
from django.utils import timezone
from rest_framework import serializers

from apps.promotions.application.services import resolve_best_promotion
from apps.promotions.infrastructure.serializers import PromotionSummarySerializer

from .models import (
    Category,
    FlipbookCatalog,
    Price,
    Product,
    ProductImage,
    ProductReview,
    ProductVariant,
    ProductVariantImage,
)


class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category
        fields = "__all__"


class FlipbookCatalogSerializer(serializers.ModelSerializer):
    class Meta:
        model = FlipbookCatalog
        fields = "__all__"


class PriceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Price
        fields = "__all__"


def _get_current_price_amount(variant) -> Decimal | None:
    """Replica el criterio del frontend (products.service.ts: getCurrentPrice):
    el primer precio con is_active=True, o el primero de la lista como fallback."""
    prices = getattr(variant, "_prefetched_active_prices", None)
    if prices is None:
        prices = list(variant.prices.all())
    if not prices:
        return None
    active = next((p for p in prices if p.is_active), prices[0])
    return active.amount


def _attach_promotions(serializer, variant):
    """Rendimiento: en vez de una consulta de promociones por variante, se leen
    todas las promociones activas UNA vez por petición (se guardan en el
    serializer raíz) y se filtran en memoria con el mismo criterio que
    get_active_promotions_for_variant (variante, producto o categoría)."""
    if getattr(variant, "_prefetched_promotions", None) is not None:
        return
    root = serializer.root
    promotions = getattr(root, "_active_promotions_cache", None)
    if promotions is None:
        from apps.promotions.infrastructure.models import Promotion

        promotions = list(Promotion.objects.filter(is_active=True, deleted_at__isnull=True))
        root._active_promotions_cache = promotions
    category_id = variant.product.category_id
    variant._prefetched_promotions = [
        promo
        for promo in promotions
        if promo.variant_id == variant.id
        or promo.product_id == variant.product_id
        or promo.category_id == category_id
    ]


def _resolve_variant_promotion(serializer, variant):
    """Calcula la mejor promoción de la variante una sola vez y la reutiliza."""
    cached = getattr(variant, "_promotion_resolution", "missing")
    if cached != "missing":
        return cached
    _attach_promotions(serializer, variant)
    resolution = resolve_best_promotion(variant, _get_current_price_amount(variant))
    variant._promotion_resolution = resolution
    return resolution


MAX_IMAGES_PER_VARIANT = 3


class ProductVariantImageSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProductVariantImage
        fields = "__all__"

    def validate_variant(self, variant):
        existing = variant.images.exclude(pk=getattr(self.instance, "pk", None))
        if existing.count() >= MAX_IMAGES_PER_VARIANT:
            raise serializers.ValidationError(
                f"Una variante no puede tener más de {MAX_IMAGES_PER_VARIANT} imágenes."
            )
        return variant


class ProductVariantSerializer(serializers.ModelSerializer):
    prices = PriceSerializer(many=True, read_only=True)
    images = ProductVariantImageSerializer(many=True, read_only=True)
    presentation_label = serializers.CharField(read_only=True)
    available_quantity = serializers.SerializerMethodField()
    minimum_quantity = serializers.SerializerMethodField()
    active_promotion = serializers.SerializerMethodField()
    discounted_price = serializers.SerializerMethodField()

    def _get_stock(self, obj):
        stocks = getattr(obj, "_prefetched_stocks", None)
        if stocks is None:
            stocks = list(obj.stocks.all())
        if not stocks:
            return None
        return stocks[0]

    def get_available_quantity(self, obj):
        stock = self._get_stock(obj)
        if stock is None:
            return None
        return float(stock.available_quantity)

    def get_minimum_quantity(self, obj):
        stock = self._get_stock(obj)
        if stock is None:
            return None
        return float(stock.minimum_quantity)

    def _resolve_promotion(self, obj):
        return _resolve_variant_promotion(self, obj)

    def get_active_promotion(self, obj):
        resolution = self._resolve_promotion(obj)
        if resolution is None:
            return None
        return PromotionSummarySerializer(resolution.promotion).data

    def get_discounted_price(self, obj):
        resolution = self._resolve_promotion(obj)
        if resolution is None:
            return None
        return resolution.discounted_amount

    class Meta:
        model = ProductVariant
        fields = "__all__"


MAX_IMAGES_PER_PRODUCT = 3


class ProductImageSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProductImage
        fields = "__all__"

    def validate_product(self, product):
        existing = product.images.exclude(pk=getattr(self.instance, "pk", None))
        if existing.count() >= MAX_IMAGES_PER_PRODUCT:
            raise serializers.ValidationError(
                f"Un producto no puede tener más de {MAX_IMAGES_PER_PRODUCT} imágenes."
            )
        return product


class ProductReviewSerializer(serializers.ModelSerializer):
    user_name = serializers.SerializerMethodField()

    class Meta:
        model = ProductReview
        fields = ("id", "product", "user", "user_name", "rating", "comment", "created_at", "updated_at")
        read_only_fields = ("user",)

    def get_user_name(self, obj):
        full_name = f"{obj.user.first_name} {obj.user.last_name}".strip()
        return full_name or obj.user.email.split("@")[0]

    def validate(self, attrs):
        request = self.context.get("request")
        product = attrs.get("product") or getattr(self.instance, "product", None)
        if request and not self.instance:
            if ProductReview.objects.filter(product=product, user=request.user).exists():
                raise serializers.ValidationError("Ya has escrito una reseña para este producto.")
        return attrs

    def create(self, validated_data):
        validated_data["user"] = self.context["request"].user
        return super().create(validated_data)


class ProductSerializer(serializers.ModelSerializer):
    variants = ProductVariantSerializer(many=True, read_only=True)
    images = ProductImageSerializer(many=True, read_only=True)
    rating_average = serializers.SerializerMethodField()
    rating_count = serializers.SerializerMethodField()
    active_promotion = serializers.SerializerMethodField()

    class Meta:
        model = Product
        fields = "__all__"

    def _ratings(self, obj):
        # Usa las reseñas precargadas (prefetch) si existen; si no, una sola consulta.
        cached = getattr(obj, "_ratings_cache", None)
        if cached is None:
            cached = [review.rating for review in obj.reviews.all()]
            obj._ratings_cache = cached
        return cached

    def get_rating_average(self, obj):
        ratings = self._ratings(obj)
        if not ratings:
            return None
        return round(sum(ratings) / len(ratings), 1)

    def get_rating_count(self, obj):
        return len(self._ratings(obj))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if self.context.get("public_images"):
            from ..interfaces.public_images import externalize_product_images

            externalize_product_images(data)
        return data

    def get_active_promotion(self, obj):
        """La mejor promoción activa entre las de sus variantes, usada para el
        badge de catálogo cuando aún no se ha seleccionado una variante."""
        best = None
        for variant in obj.variants.all():
            resolution = _resolve_variant_promotion(self, variant)
            if resolution is None:
                continue
            if best is None or resolution.promotion.discount_value > best.promotion.discount_value:
                best = resolution
        return PromotionSummarySerializer(best.promotion).data if best else None


class CompleteProductSerializer(serializers.Serializer):
    """Crea Product + ProductVariant + Price en una sola transacción atómica.

    Evita el problema de productos huérfanos que quedaban en la base de datos
    cuando la creación de la variante o el precio fallaba después de que el
    producto ya se había creado en una llamada separada.
    """

    category = serializers.PrimaryKeyRelatedField(queryset=Category.objects.all())
    name = serializers.CharField(max_length=180)
    slug = serializers.SlugField(max_length=50)
    description = serializers.CharField(required=False, allow_blank=True, default="")
    image_url = serializers.CharField(required=False, allow_blank=True, default="")
    images = serializers.ListField(
        child=serializers.CharField(allow_blank=True), required=False, default=list,
    )
    is_active = serializers.BooleanField(required=False, default=True)
    is_featured = serializers.BooleanField(required=False, default=False)

    sku = serializers.CharField(max_length=80)
    variant_name = serializers.CharField(max_length=150)
    presentation_number = serializers.DecimalField(
        max_digits=10, decimal_places=3, required=False, allow_null=True, default=None,
    )
    presentation_unit = serializers.ChoiceField(
        choices=ProductVariant.PresentationUnit.choices, required=False, allow_blank=True, default="",
    )
    variant_attributes = serializers.JSONField(required=False, default=dict)
    cost = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, default=Decimal("0"))
    variant_image_url = serializers.CharField(required=False, allow_blank=True, default="")
    variant_images = serializers.ListField(
        child=serializers.CharField(allow_blank=True), required=False, default=list,
    )

    price = serializers.DecimalField(max_digits=14, decimal_places=2)

    def validate_slug(self, value):
        if Product.objects.filter(slug=value).exists():
            raise serializers.ValidationError("Ya existe un producto con ese slug.")
        return value

    def validate_images(self, value):
        if len(value) > MAX_IMAGES_PER_PRODUCT:
            raise serializers.ValidationError(
                f"Un producto no puede tener más de {MAX_IMAGES_PER_PRODUCT} imágenes."
            )
        return value

    def validate_sku(self, value):
        if ProductVariant.objects.filter(sku=value).exists():
            raise serializers.ValidationError("Ya existe una variante con ese SKU/código.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        product = Product.objects.create(
            category=validated_data["category"],
            name=validated_data["name"],
            slug=validated_data["slug"],
            description=validated_data.get("description", ""),
            image_url=validated_data.get("image_url", ""),
            is_active=validated_data.get("is_active", True),
            is_featured=validated_data.get("is_featured", False),
        )
        for position, image_url in enumerate(validated_data.get("images") or []):
            if not image_url:
                continue
            ProductImage.objects.create(
                product=product,
                image=image_url,
                position=position,
                is_primary=position == 0,
            )
        variant = ProductVariant.objects.create(
            product=product,
            sku=validated_data["sku"],
            name=validated_data["variant_name"],
            presentation_number=validated_data.get("presentation_number"),
            presentation_unit=validated_data.get("presentation_unit", ""),
            attributes=validated_data.get("variant_attributes") or {},
            cost=validated_data.get("cost", Decimal("0")),
            image_url=validated_data.get("variant_image_url", ""),
            is_active=validated_data.get("is_active", True),
        )
        for position, image_url in enumerate(validated_data.get("variant_images") or []):
            if not image_url:
                continue
            ProductVariantImage.objects.create(
                variant=variant,
                image=image_url,
                position=position,
                is_primary=position == 0,
            )
        Price.objects.create(
            variant=variant,
            amount=validated_data["price"],
            currency="COP",
            valid_from=timezone.now(),
            valid_until=None,
            is_active=True,
        )
        return product


class CompleteVariantSerializer(serializers.Serializer):
    """Agrega una ProductVariant + Price a un Product YA EXISTENTE, en una sola
    transacción atómica (misma razón que CompleteProductSerializer: evita
    variantes sin precio si el segundo paso fallara por separado)."""

    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    sku = serializers.CharField(max_length=80)
    variant_name = serializers.CharField(max_length=150)
    presentation_number = serializers.DecimalField(
        max_digits=10, decimal_places=3, required=False, allow_null=True, default=None,
    )
    presentation_unit = serializers.ChoiceField(
        choices=ProductVariant.PresentationUnit.choices, required=False, allow_blank=True, default="",
    )
    variant_attributes = serializers.JSONField(required=False, default=dict)
    cost = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, default=Decimal("0"))
    variant_image_url = serializers.CharField(required=False, allow_blank=True, default="")
    variant_images = serializers.ListField(
        child=serializers.CharField(allow_blank=True), required=False, default=list,
    )
    is_active = serializers.BooleanField(required=False, default=True)
    price = serializers.DecimalField(max_digits=14, decimal_places=2)

    def validate_sku(self, value):
        if ProductVariant.objects.filter(sku=value).exists():
            raise serializers.ValidationError("Ya existe una variante con ese SKU/código.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        variant = ProductVariant.objects.create(
            product=validated_data["product"],
            sku=validated_data["sku"],
            name=validated_data["variant_name"],
            presentation_number=validated_data.get("presentation_number"),
            presentation_unit=validated_data.get("presentation_unit", ""),
            attributes=validated_data.get("variant_attributes") or {},
            cost=validated_data.get("cost", Decimal("0")),
            image_url=validated_data.get("variant_image_url", ""),
            is_active=validated_data.get("is_active", True),
        )
        for position, image_url in enumerate(validated_data.get("variant_images") or []):
            if not image_url:
                continue
            ProductVariantImage.objects.create(
                variant=variant,
                image=image_url,
                position=position,
                is_primary=position == 0,
            )
        Price.objects.create(
            variant=variant,
            amount=validated_data["price"],
            currency="COP",
            valid_from=timezone.now(),
            valid_until=None,
            is_active=True,
        )
        return variant
