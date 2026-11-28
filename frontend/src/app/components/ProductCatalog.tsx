import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Search, SlidersHorizontal, Grid, List,
  Heart, Eye, ShoppingBag, Share2,
  Package, Star, X, ChevronLeft, ChevronRight,
  Minus, Plus, ChevronUp, ChevronDown, Truck, ShieldCheck, Leaf,
} from 'lucide-react';

import { useCart } from '../contexts/CartContext';
import { useSearch } from '../contexts/SearchContext';
import { useUser } from '../contexts/UserContext';
import { useToast } from '../contexts/ToastContext';
import {
  getCategories,
  getProductById,
  getProductBySlug,
  getProducts,
  PUBLIC_PRODUCT_LIST_PARAMS,
  type Product as CatalogProduct,
  type ProductCategory,
  type ProductVariant,
} from '../services/products.service';
import {
  getProductReviews,
  createProductReview,
  updateProductReview,
  deleteProductReview,
  type ProductReview,
} from '../services/reviews.service';
import { forceBodyScrollUnlock, useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { NavigationBar } from './NavigationBar';

const OLIVE = '#2D3A1F';

type ViewMode = 'grid' | 'list';
type PriceRange = 'all' | 'low' | 'mid' | 'high';
type CollectionFilter = 'all' | 'featured' | 'recent';
type CatalogBadge = 'nuevo' | 'destacado' | 'oferta';
type ProductGalleryItem = {
  src: string;
  size: string | null;
  variantId?: string;
};

const FALLBACK_IMAGE =
  'https://images.unsplash.com/photo-1608248597279-f99d160bfcbc?w=900&q=80';
const PRODUCTS_PER_PAGE = 6;
const INITIAL_PRODUCTS_LIMIT = 24;
const FULL_PRODUCTS_LIMIT = 100;
const PRODUCT_LINK_PARAM = 'producto';
const PRODUCT_VARIANT_PARAM = 'variante';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/* ── Helpers ── */
function formatPrice(price: number | null, currency = 'COP'): string {
  if (price === null) return 'Consultar';
  return new Intl.NumberFormat('es-CO', {
    style: 'currency', currency, maximumFractionDigits: 0,
  }).format(price);
}

const STOCK_DISPLAY_CAP = 1000;

function formatStockLabel(quantity: number): string {
  if (quantity > STOCK_DISPLAY_CAP) return `+${STOCK_DISPLAY_CAP.toLocaleString('es-CO')} disponibles`;
  return `${Math.floor(quantity).toLocaleString('es-CO')} disponible${quantity === 1 ? '' : 's'}`;
}

function isRecentProduct(createdAt: string): boolean {
  const t = new Date(createdAt).getTime();
  if (Number.isNaN(t)) return false;
  return Date.now() - t <= 1000 * 60 * 60 * 24 * 30;
}

function hasActivePromotion(product: CatalogProduct): boolean {
  if (product.active_promotion) return true;
  return product.variants.some(v => v.active_promotion != null);
}

function getDiscountedPrice(product: CatalogProduct, variant?: ProductVariant | null): number | null {
  if (variant !== undefined) return variant?.discounted_price ?? null;
  const promoVariant = product.variants.find(v => v.discounted_price != null);
  return promoVariant?.discounted_price ?? null;
}

function getDiscountPercentage(product: CatalogProduct, variant?: ProductVariant | null): number | null {
  // Sin presentación elegida se compara con el precio original de la MISMA
  // presentación en oferta (no con el precio base del producto, que puede ser
  // de otra presentación más barata y daba porcentajes negativos como -179%).
  const source = variant !== undefined ? variant : product.variants.find(v => v.discounted_price != null);
  const original = source?.current_price ?? (variant === undefined && !source ? product.price : null);
  const discounted = getDiscountedPrice(product, variant);
  if (original == null || discounted == null || original <= 0) return null;
  const percent = Math.round(((original - discounted) / original) * 100);
  return percent > 0 && percent < 100 ? percent : null;
}

/**
 * Fotos del carrusel principal: todas pertenecen a la MISMA variante/presentación
 * seleccionada (su propia galería de hasta 3 fotos). No mezcla fotos de otras
 * presentaciones ni fotos genéricas del producto.
 */
function getVariantGallery(product: CatalogProduct, selectedVariant?: ProductVariant | null): ProductGalleryItem[] {
  const items: ProductGalleryItem[] = [];
  const seen = new Set<string>();

  const add = (src: string | null | undefined, size: string | null, variantId?: string) => {
    if (!src || seen.has(src)) return;
    seen.add(src);
    items.push({ src, size, variantId });
  };

  const variantImages = selectedVariant?.images ?? [];
  if (variantImages.length > 0) {
    [...variantImages]
      .sort((a, b) => (a.is_primary === b.is_primary ? a.position - b.position : a.is_primary ? -1 : 1))
      .forEach(img => add(img.image, selectedVariant?.presentation ?? null, selectedVariant?.id));
  } else {
    add(selectedVariant?.image_url, selectedVariant?.presentation ?? null, selectedVariant?.id);
  }
  if (items.length === 0) {
    add(product.primary_image, selectedVariant?.presentation ?? null);
  }
  if (items.length === 0) {
    add(FALLBACK_IMAGE, selectedVariant?.presentation ?? null);
  }

  return items;
}

/**
 * Una imagen representativa por cada variante/presentación distinta del MISMO
 * producto. Solo tiene sentido mostrarla si el producto tiene más de una variante.
 */
function getSiblingVariantThumbnails(product: CatalogProduct): ProductGalleryItem[] {
  if (product.variants.length <= 1) return [];
  const items: ProductGalleryItem[] = [];
  const seen = new Set<string>();

  product.variants.forEach(variant => {
    const primaryImage = [...variant.images].sort((a, b) => (a.is_primary === b.is_primary ? a.position - b.position : a.is_primary ? -1 : 1))[0];
    const src = primaryImage?.image || variant.image_url || FALLBACK_IMAGE;
    if (seen.has(variant.presentation)) return;
    seen.add(variant.presentation);
    items.push({ src, size: variant.presentation, variantId: variant.id });
  });

  return items;
}

function getDisplayedPrice(product: CatalogProduct, variant?: ProductVariant | null): number | null {
  return getDiscountedPrice(product, variant) ?? variant?.current_price ?? product.price;
}

function getProductOriginalPrice(product: CatalogProduct, variant?: ProductVariant | null): number | null {
  return variant?.current_price ?? product.price;
}

function getProductBadge(product: CatalogProduct): CatalogBadge | undefined {
  if (hasActivePromotion(product)) return 'oferta';
  if (product.is_featured) return 'destacado';
  if (isRecentProduct(product.created_at)) return 'nuevo';
  return undefined;
}

function getProductLinkKey(product: CatalogProduct): string {
  return product.slug || product.id;
}

function getProductShareUrl(product: CatalogProduct, variant?: ProductVariant | null): string {
  const url = new URL('/', window.location.origin);
  url.searchParams.set(PRODUCT_LINK_PARAM, getProductLinkKey(product));
  if (variant?.id) {
    url.searchParams.set(PRODUCT_VARIANT_PARAM, variant.id);
  }
  url.hash = 'catalogo';
  return url.toString();
}

function findProductByLink(products: CatalogProduct[], value: string | null): CatalogProduct | null {
  if (!value) return null;
  const normalized = decodeURIComponent(value).trim().toLowerCase();
  return products.find(product => (
    product.slug.toLowerCase() === normalized ||
    product.id.toLowerCase() === normalized
  )) ?? null;
}

function mergeProducts(base: CatalogProduct[], extras: Array<CatalogProduct | null | undefined>): CatalogProduct[] {
  const merged = [...base];
  extras.filter(Boolean).forEach(product => {
    const existingIndex = merged.findIndex(item => item.id === product.id);
    if (existingIndex >= 0) {
      merged[existingIndex] = product;
    } else {
      merged.unshift(product);
    }
  });
  return merged;
}

async function fetchLinkedProduct(value: string | null): Promise<CatalogProduct | null> {
  if (!value) return null;
  const key = decodeURIComponent(value).trim();
  if (!key) return null;

  try {
    return await getProductBySlug(key);
  } catch {
    if (!UUID_PATTERN.test(key)) return null;
  }

  try {
    const product = await getProductById(key);
    return product.is_active ? product : null;
  } catch {
    return null;
  }
}

function warmImageCache(urls: string[]): void {
  urls.filter(Boolean).slice(0, 6).forEach(src => {
    const image = new Image();
    image.decoding = 'async';
    image.src = src;
  });
}

function getPrimaryVariantImage(variant?: ProductVariant | null): string | null {
  if (!variant) return null;
  const primaryImage = [...variant.images].sort((left, right) => (
    left.is_primary === right.is_primary ? left.position - right.position : left.is_primary ? -1 : 1
  ))[0];
  return primaryImage?.image || variant.image_url || null;
}

function getProductImage(product: CatalogProduct, variant?: ProductVariant | null): string {
  return getPrimaryVariantImage(variant) || product.primary_image || product.image_urls[0] || FALLBACK_IMAGE;
}


function getProductSizes(product: CatalogProduct): string[] {
  return product.sizes.length > 0 ? product.sizes : ['Presentación única'];
}

function getProductDescription(product: CatalogProduct): string {
  if (product.description.trim()) return product.description;
  return `Disponible en ${getProductSizes(product).length} presentación(es).`;
}

// Texto guardado en la presentación (attributes): beneficios, ingredientes, modo de uso.
// Si la presentación no lo tiene, se usa el de otra presentación del mismo producto.
function getVariantInfo(product: CatalogProduct, variant: ProductVariant | undefined, keys: string[]): string {
  const read = (v?: ProductVariant) => {
    for (const [key, value] of Object.entries(v?.attributes ?? {})) {
      if (keys.includes(key.toLowerCase()) && typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  };
  return read(variant) || product.variants.map(read).find(Boolean) || '';
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'No se pudo cargar el catálogo en este momento.';
}

/* ── Stars ── */
function Stars({ n = 4, size = 'w-3 h-3' }: { n?: number; size?: string }) {
  return (
    <div className="flex items-center gap-0.5">
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i}
          className={`${size} ${i < n ? 'fill-amber-400 text-amber-400' : 'fill-stone-200 text-stone-200'}`}
          strokeWidth={0}
        />
      ))}
    </div>
  );
}

/* ── Acordeón ── */
function Accordion({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-stone-200">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between py-4 text-[13px] text-stone-700 font-medium hover:text-stone-900 transition-colors"
      >
        {label}
        <span className="text-stone-400 text-lg leading-none">{open ? '−' : '+'}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: 'easeInOut' }}
            className="overflow-hidden"
          >
            <div className="pb-4 text-[12.5px] text-stone-500 leading-relaxed">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ── Selector de estrellas interactivo ── */
function StarPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [hover, setHover] = useState(0);
  return (
    <div className="flex items-center gap-1" onMouseLeave={() => setHover(0)}>
      {Array.from({ length: 5 }, (_, i) => {
        const n = i + 1;
        const filled = n <= (hover || value);
        return (
          <button
            key={n}
            type="button"
            onMouseEnter={() => setHover(n)}
            onClick={() => onChange(n)}
            className="p-0.5"
            aria-label={`${n} estrella${n === 1 ? '' : 's'}`}
          >
            <Star
              className={`w-6 h-6 transition-colors ${filled ? 'fill-amber-400 text-amber-400' : 'fill-stone-200 text-stone-200'}`}
              strokeWidth={0}
            />
          </button>
        );
      })}
    </div>
  );
}

function formatReviewDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
}

/* ── Sección de reseñas estilo Play Store ── */
function ProductReviewsSection({
  productId,
  reviews,
  loading,
  currentUserId,
  onLoginRequired,
  onSubmit,
  onDelete,
}: {
  productId: string;
  reviews: ProductReview[];
  loading: boolean;
  currentUserId: string | null | undefined;
  onLoginRequired: () => void;
  onSubmit: (rating: number, comment: string) => Promise<void>;
  onDelete: (reviewId: string) => Promise<void>;
}) {
  const myReview = reviews.find(r => r.user === currentUserId) ?? null;
  const [rating, setRating] = useState(myReview?.rating ?? 0);
  const [comment, setComment] = useState(myReview?.comment ?? '');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setRating(myReview?.rating ?? 0);
    setComment(myReview?.comment ?? '');
  }, [myReview?.id, productId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (currentUserId === null || currentUserId === undefined) {
      onLoginRequired();
      return;
    }
    if (rating === 0) return;
    setSubmitting(true);
    try {
      await onSubmit(rating, comment.trim());
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mt-16 pt-10 border-t border-stone-100">
      <h2 className="text-[20px] font-light text-stone-900 mb-6" style={{ fontFamily: "'Playfair Display', serif" }}>
        Reseñas de clientes
      </h2>

      <div className="grid md:grid-cols-2 gap-8">
        {/* Formulario para escribir/editar reseña */}
        <div className="bg-white rounded-2xl p-5 shadow-[0_14px_40px_rgba(28,25,23,0.07)]">
          <p className="text-[12.5px] font-semibold text-stone-700 mb-3">
            {myReview ? 'Edita tu reseña' : '¿Ya probaste este producto?'}
          </p>
          <form onSubmit={handleSubmit} className="space-y-3">
            <StarPicker value={rating} onChange={setRating} />
            <textarea
              value={comment}
              onChange={e => setComment(e.target.value)}
              placeholder="Cuéntanos qué te pareció..."
              rows={3}
              className="w-full rounded-xl border-0 bg-stone-50 px-3 py-2.5 text-[13px] text-stone-700 outline-none focus:bg-white focus:ring-2 focus:ring-stone-200 resize-none transition"
            />
            <button
              type="submit"
              disabled={submitting || rating === 0}
              className="px-5 py-2.5 text-[11px] tracking-[0.2em] uppercase font-semibold rounded-xl text-white disabled:opacity-40 transition-opacity active:scale-[0.98]"
              style={{ backgroundColor: OLIVE }}
            >
              {submitting ? 'Enviando...' : myReview ? 'Actualizar reseña' : 'Publicar reseña'}
            </button>
          </form>
        </div>

        {/* Resumen */}
        <div className="flex items-center justify-center bg-white rounded-2xl p-5 shadow-[0_14px_40px_rgba(28,25,23,0.07)]">
          {reviews.length > 0 ? (
            <div className="text-center">
              <p className="text-[36px] font-semibold text-stone-900 leading-none mb-1">
                {(reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length).toFixed(1)}
              </p>
              <Stars n={Math.round(reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length)} size="w-4 h-4" />
              <p className="text-[11.5px] text-stone-500 mt-2">{reviews.length} reseña{reviews.length === 1 ? '' : 's'}</p>
            </div>
          ) : (
            <p className="text-[13px] text-stone-400">Aún no hay reseñas para este producto.</p>
          )}
        </div>
      </div>

      {/* Lista de reseñas */}
      <div className="mt-8 space-y-5">
        {loading && <p className="text-[13px] text-stone-400">Cargando reseñas...</p>}
        {!loading && reviews.map(review => (
          <div key={review.id} className="rounded-2xl bg-white p-5 shadow-[0_12px_36px_rgba(28,25,23,0.06)]">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-stone-100 flex items-center justify-center text-[12px] font-semibold text-stone-600">
                  {review.userName.charAt(0).toUpperCase()}
                </div>
                <div>
                  <p className="text-[12.5px] font-semibold text-stone-800">{review.userName}</p>
                  <div className="flex items-center gap-2">
                    <Stars n={review.rating} size="w-3 h-3" />
                    <span className="text-[10.5px] text-stone-400">{formatReviewDate(review.createdAt)}</span>
                  </div>
                </div>
              </div>
              {review.user === currentUserId && (
                <button
                  onClick={() => onDelete(review.id)}
                  className="text-[10.5px] text-stone-400 hover:text-rose-500 transition-colors"
                >
                  Eliminar
                </button>
              )}
            </div>
            {review.comment && (
              <p className="text-[13px] text-stone-600 leading-relaxed pl-[42px]">{review.comment}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Página de producto completa (overlay) ── */
export function ProductPage({
  product,
  allProducts,
  selectedSizes,
  onSelectSize,
  onAddToCart,
  onToggleSave,
  isSaved,
  onClose,
  isProductSaved,
  onNavigateTo,
  onLoginRequired,
}: {
  product: CatalogProduct;
  allProducts: CatalogProduct[];
  selectedSizes: Record<string, string>;
  onSelectSize: (id: string, size: string) => void;
  onAddToCart: (p: CatalogProduct) => void;
  onToggleSave: (id: string, name: string) => void;
  isSaved: boolean;
  onClose: () => void;
  isProductSaved: (id: string) => boolean;
  onNavigateTo: (p: CatalogProduct) => void;
  onLoginRequired?: () => void;
}) {
  const sizes = getProductSizes(product);
  const selSize = selectedSizes[product.id] ?? sizes[0];
  const selVariant = product.variants.find(v => v.presentation === selSize) ?? product.variants[0];
  const gallery = useMemo(() => getVariantGallery(product, selVariant), [product, selVariant]);
  const images = gallery.map(item => item.src);
  const siblingThumbnails = useMemo(() => getSiblingVariantThumbnails(product), [product]);
  const [activeImg, setActiveImg] = useState(0);
  const [qty, setQty] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const reviewsRef = useRef<HTMLDivElement>(null);
  const { currentUser } = useUser();
  const toast = useToast();

  const [reviews, setReviews] = useState<ProductReview[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(true);

  const related = allProducts
    .filter(p => p.id !== product.id && p.category_id === product.category_id)
    .slice(0, 3);

  // Resetear estado al cambiar de producto y scrollear arriba
  useEffect(() => {
    setActiveImg(0);
    setQty(1);
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [product.id]);

  // Volver a la imagen principal al cambiar de talla/variante
  useEffect(() => {
    setActiveImg(0);
  }, [selSize]);

  useEffect(() => {
    if (activeImg >= images.length) setActiveImg(0);
  }, [activeImg, images.length]);

  const activateGalleryImage = (index: number) => {
    const safeIndex = ((index % images.length) + images.length) % images.length;
    const item = gallery[safeIndex];
    setActiveImg(safeIndex);
    if (item?.size && item.size !== selSize) {
      onSelectSize(product.id, item.size);
    }
  };

  useEffect(() => {
    let isMounted = true;
    setReviewsLoading(true);
    getProductReviews(product.id)
      .then(data => { if (isMounted) setReviews(data); })
      .catch(() => { if (isMounted) toast.error('No se pudieron cargar las reseñas.'); })
      .finally(() => { if (isMounted) setReviewsLoading(false); });
    return () => { isMounted = false; };
  }, [product.id]);

  const reviewSummary = useMemo(() => {
    if (reviews.length === 0) return { average: null as number | null, count: 0 };
    const average = reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length;
    return { average, count: reviews.length };
  }, [reviews]);

  const handleReviewSubmit = async (rating: number, comment: string) => {
    const existing = reviews.find(r => r.user === currentUser?.id);
    try {
      if (existing) {
        const updated = await updateProductReview(existing.id, { rating, comment });
        setReviews(prev => prev.map(r => (r.id === updated.id ? updated : r)));
        toast.success('Reseña actualizada');
      } else {
        const created = await createProductReview(product.id, { rating, comment });
        setReviews(prev => [created, ...prev]);
        toast.success('¡Gracias por tu reseña!');
      }
    } catch (e) {
      toast.error(getErrorMessage(e));
    }
  };

  const handleShare = async () => {
    const url = getProductShareUrl(product, selVariant);
    try {
      if (navigator.share) {
        await navigator.share({
          title: product.name,
          text: `Mira este producto de Juhnios Rold: ${product.name}`,
          url,
        });
        return;
      }
      await navigator.clipboard.writeText(url);
      toast.success('Link del producto copiado');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      toast.error('No se pudo compartir el producto. Copia el enlace desde la barra del navegador.');
    }
  };

  const handleReviewDelete = async (reviewId: string) => {
    try {
      await deleteProductReview(reviewId);
      setReviews(prev => prev.filter(r => r.id !== reviewId));
      toast.success('Reseña eliminada');
    } catch (e) {
      toast.error(getErrorMessage(e));
    }
  };

  useBodyScrollLock(true);

  return (
    <motion.div
      ref={scrollRef}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22 }}
      className="fixed inset-0 z-[80] bg-white overflow-y-auto"
    >
      {/* ── Top bar: breadcrumb + cerrar ── */}
      <NavigationBar variant="solid" onLoginClick={onLoginRequired} onNavigateClick={onClose} />
      <div className="h-[78px] sm:h-[90px]" />

      <div className="sticky top-[78px] sm:top-[90px] z-30 bg-white/95 backdrop-blur-sm border-b border-stone-100 px-6 md:px-10 lg:px-16 py-3 flex items-center justify-between">
        <nav className="flex items-center gap-1.5 text-[12px] leading-none text-stone-400">
          <button onClick={onClose} className="text-[12px] leading-none hover:text-stone-700 transition-colors">Inicio</button>
          <ChevronRight className="w-3 h-3" strokeWidth={1.5} />
          <span className="text-[12px] leading-none text-stone-500">{product.category_name}</span>
          <ChevronRight className="w-3 h-3" strokeWidth={1.5} />
          <span className="text-[12px] leading-none text-stone-800 font-medium truncate max-w-[200px]">{product.name}</span>
        </nav>
        <div className="flex items-center gap-1.5">
          <motion.button
            whileTap={{ scale: 0.92 }}
            onClick={handleShare}
            className="p-2 rounded-full hover:bg-stone-100 active:bg-stone-100 transition-colors text-stone-400 hover:text-stone-700 touch-manipulation"
            aria-label="Compartir producto"
          >
            <Share2 className="w-4 h-4" strokeWidth={1.5} />
          </motion.button>
          <motion.button
            whileTap={{ scale: 0.92 }}
            onClick={onClose}
            className="p-2 rounded-full hover:bg-stone-100 active:bg-stone-100 transition-colors text-stone-400 hover:text-stone-700 touch-manipulation"
            aria-label="Cerrar producto"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </motion.button>
        </div>
      </div>

      {/* ── CUERPO PRINCIPAL ── */}
      <div className="max-w-[1160px] mx-auto px-6 md:px-10 lg:px-16 py-10">
        <div className="grid lg:grid-cols-[auto_1fr_380px] gap-6 lg:gap-10 items-start">

          {/* Columna 1: Thumbnail rail vertical */}
          <div className="hidden lg:flex flex-col items-center gap-2 w-[104px]">
            <button
              onClick={() => activateGalleryImage(Math.max(0, activeImg - 1))}
              disabled={activeImg === 0}
              className="p-1.5 text-stone-300 hover:text-stone-600 disabled:opacity-20 transition-colors"
            >
              <ChevronUp className="w-5 h-5" strokeWidth={1.5} />
            </button>
            {(siblingThumbnails.length > 0 ? siblingThumbnails : gallery).map((item, i) => {
              const isSiblingMode = siblingThumbnails.length > 0;
              const isActive = isSiblingMode ? item.size === selSize : activeImg === i;
              return (
                <button
                  key={item.variantId ?? i}
                  onClick={() => (isSiblingMode ? item.size && onSelectSize(product.id, item.size) : activateGalleryImage(i))}
                  className={`w-[100px] h-[100px] rounded-xl overflow-hidden border-2 bg-white transition-all duration-150 flex-shrink-0 ${
                    isActive
                      ? 'border-stone-800 shadow-sm'
                      : 'border-stone-200 opacity-55 hover:opacity-100 hover:border-stone-400'
                  }`}
                >
                  <img src={item.src} alt="" className="w-full h-full object-contain p-2" draggable={false} loading="lazy" decoding="async" />
                </button>
              );
            })}
            <button
              onClick={() => activateGalleryImage(Math.min(images.length - 1, activeImg + 1))}
              disabled={activeImg === images.length - 1}
              className="p-1.5 text-stone-300 hover:text-stone-600 disabled:opacity-20 transition-colors"
            >
              <ChevronDown className="w-5 h-5" strokeWidth={1.5} />
            </button>
          </div>

          {/* Columna 2: Imagen principal + miniaturas de la variante actual */}
          <div className="flex flex-col gap-3">
            <div className="relative rounded-2xl overflow-hidden bg-white" style={{ aspectRatio: '3/4' }}>
              <AnimatePresence mode="wait">
                <motion.img
                  key={`${product.id}-${activeImg}`}
                  src={images[activeImg]}
                  alt={product.name}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                  className="w-full h-full object-contain p-5 sm:p-7 lg:p-8"
                  draggable={false}
                  loading="eager"
                  decoding="async"
                  fetchPriority="high"
                />
              </AnimatePresence>
              {images.length > 1 && (
                <>
                  <button
                    onClick={() => activateGalleryImage(activeImg - 1)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 p-2 bg-white/85 rounded-full text-stone-600 shadow hover:bg-white transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                  <button
                    onClick={() => activateGalleryImage(activeImg + 1)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-2 bg-white/85 rounded-full text-stone-600 shadow hover:bg-white transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                  <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex gap-2">
                    {images.map((_, i) => (
                      <button key={i} onClick={() => activateGalleryImage(i)}
                        className={`rounded-full transition-all duration-300 ${
                          activeImg === i ? 'w-6 h-1.5 bg-stone-700' : 'w-1.5 h-1.5 bg-stone-300/70 hover:bg-stone-400'
                        }`}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>

            {gallery.length > 1 && (
              <div className="flex gap-2 overflow-x-auto">
                {gallery.map((item, i) => (
                  <button
                    key={item.variantId ? `${item.variantId}-${i}` : i}
                    onClick={() => activateGalleryImage(i)}
                    className={`w-16 h-16 rounded-lg overflow-hidden border-2 bg-white flex-shrink-0 transition-all duration-150 ${
                      activeImg === i
                        ? 'border-stone-800 shadow-sm'
                        : 'border-stone-200 opacity-60 hover:opacity-100 hover:border-stone-400'
                    }`}
                  >
                    <img src={item.src} alt="" className="w-full h-full object-contain p-1.5" draggable={false} loading="lazy" decoding="async" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Columna 3: Panel derecho */}
          <div className="flex flex-col">
            <p className="text-[10px] tracking-[0.28em] uppercase text-stone-400 mb-2">{product.category_name}</p>
            <h1 className="text-[32px] font-light text-stone-900 leading-tight mb-3" style={{ fontFamily: "'Playfair Display', serif" }}>
              {product.name}
            </h1>
            <p className="text-[13px] text-stone-500 leading-relaxed mb-4">{getProductDescription(product)}</p>

            <button
              onClick={() => reviewsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              className="flex items-center gap-2 mb-5 w-fit"
            >
              <Stars n={Math.round(reviewSummary.average ?? 0)} size="w-3.5 h-3.5" />
              <span className="text-[11.5px] text-stone-500 hover:text-stone-700 transition-colors">
                {reviewSummary.count > 0
                  ? `${reviewSummary.average?.toFixed(1)} · ${reviewSummary.count} reseña${reviewSummary.count === 1 ? '' : 's'}`
                  : 'Sé el primero en opinar'}
              </span>
            </button>

            {getDiscountedPrice(product, selVariant) !== null ? (
              <div className="mb-6">
                {getDiscountPercentage(product, selVariant) !== null && (
                  <span className="mb-2 inline-flex items-baseline gap-1 rounded-full bg-[#E0103F] px-3 py-1 text-white leading-none shadow-sm">
                    <span className="text-[16px] font-extrabold tracking-tight">-{getDiscountPercentage(product, selVariant)}%</span>
                    <span className="text-[9px] font-bold tracking-wider">OFERTA</span>
                  </span>
                )}
                <p className="flex items-baseline gap-3">
                  <span className="text-[16px] font-semibold text-stone-400 line-through">
                    {formatPrice(getProductOriginalPrice(product, selVariant), product.currency ?? 'COP')}
                  </span>
                  <span className="text-[32px] font-extrabold leading-none text-[#0F6B3A]">
                    {formatPrice(getDisplayedPrice(product, selVariant), product.currency ?? 'COP')}
                  </span>
                </p>
              </div>
            ) : (
              <p className="text-[28px] font-semibold text-stone-900 mb-6">
                {formatPrice(getDisplayedPrice(product, selVariant), product.currency ?? 'COP')}
              </p>
            )}
            <div className="w-full h-px bg-stone-100 mb-6" />

            {sizes.length > 0 && (
              <div className="mb-5">
                <p className="text-[9.5px] tracking-[0.28em] uppercase text-stone-500 font-semibold mb-3">Tamaño</p>
                <div className="flex flex-wrap gap-2">
                  {sizes.map(size => (
                    <button key={size} onClick={() => onSelectSize(product.id, size)}
                      className={`px-4 py-2 text-[12.5px] rounded-lg border transition-all font-semibold ${
                        selSize === size ? 'border-[#2D3A1F] bg-[#2D3A1F] text-white shadow-sm' : 'border-stone-200 text-stone-500 hover:border-stone-400'
                      }`}
                      aria-pressed={selSize === size}
                    >{size}</button>
                  ))}
                </div>
              </div>
            )}

            {selVariant?.available_quantity !== null && selVariant?.available_quantity !== undefined && (
              <p className={`text-[11.5px] mb-5 ${selVariant.available_quantity <= 0 ? 'text-red-600 font-semibold' : 'text-stone-500'}`}>
                {selVariant.available_quantity <= 0 ? 'Agotado' : `Stock: ${formatStockLabel(selVariant.available_quantity)}`}
              </p>
            )}

            <div className="mb-6">
              <p className="text-[9.5px] tracking-[0.28em] uppercase text-stone-500 font-semibold mb-3">Cantidad</p>
              <div className="flex items-center border border-stone-200 rounded-xl w-fit overflow-hidden">
                <button onClick={() => setQty(q => Math.max(1, q - 1))}
                  className="px-4 py-3 text-stone-500 hover:text-stone-900 hover:bg-stone-50 transition-colors">
                  <Minus className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
                <span className="px-5 py-3 text-[13px] font-medium text-stone-800 border-x border-stone-200 min-w-[52px] text-center">{qty}</span>
                <button onClick={() => setQty(q => q + 1)}
                  className="px-4 py-3 text-stone-500 hover:text-stone-900 hover:bg-stone-50 transition-colors">
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            </div>

            <div className="flex gap-2 mb-6">
              <motion.button whileHover={{ opacity: 0.88 }} whileTap={{ scale: 0.97 }}
                onClick={() => onAddToCart(product)}
                className="flex-1 py-4 text-white text-[11px] tracking-[0.26em] uppercase font-semibold rounded-xl"
                style={{ backgroundColor: OLIVE }}
              >
                Añadir al carrito
              </motion.button>
              <button onClick={() => onToggleSave(product.id, product.name)}
                className={`p-4 rounded-xl border-2 transition-all ${
                  isSaved ? 'bg-rose-500 border-rose-500 text-white' : 'border-stone-200 text-stone-400 hover:border-rose-300 hover:text-rose-400'
                }`}
              >
                <Heart className={`w-4 h-4 ${isSaved ? 'fill-current' : ''}`} strokeWidth={1.5} />
              </button>
            </div>

            <div className="mb-6 rounded-2xl bg-[#FAF9F6] px-5 py-4">
              {[
                { Icon: Truck, text: 'Envíos a toda Colombia' },
                { Icon: ShieldCheck, text: 'Pagos seguros' },
                { Icon: Leaf, text: 'Ingredientes naturales' },
              ].map(({ Icon, text }) => (
                <div key={text} className="flex min-h-8 items-center gap-3">
                  <Icon className="h-3.5 w-3.5 flex-shrink-0 text-stone-400" strokeWidth={1.45} />
                  <span className="text-[12px] leading-snug text-stone-600">{text}</span>
                </div>
              ))}
            </div>

            <div>
              <Accordion label="Descripción">{getProductDescription(product)}</Accordion>
              {getVariantInfo(product, selVariant, ['benefits', 'beneficios']) && (
                <Accordion label="Beneficios">
                  <span className="whitespace-pre-line">{getVariantInfo(product, selVariant, ['benefits', 'beneficios'])}</span>
                </Accordion>
              )}
              <Accordion label="Ingredientes">
                <span className="whitespace-pre-line">
                  {getVariantInfo(product, selVariant, ['ingredients', 'ingredientes'])
                    || 'Fórmula con ingredientes de origen botánico seleccionados por su eficacia. Libre de sulfatos, parabenos y siliconas.'}
                </span>
              </Accordion>
              <Accordion label="Modo de uso">
                <span className="whitespace-pre-line">
                  {getVariantInfo(product, selVariant, ['how_to_use', 'modo_de_uso', 'mododeuso'])
                    || 'Aplicar sobre la zona a tratar, húmeda o seca. Masajear suavemente y dejar actuar. Enjuagar si es necesario.'}
                </span>
              </Accordion>
              <Accordion label="Envíos y devoluciones">
                Envío estándar 3–5 días hábiles. Express 24–48 h. Devoluciones gratuitas los primeros 30 días.
              </Accordion>
            </div>
          </div>
        </div>

        <div ref={reviewsRef}>
          <ProductReviewsSection
            productId={product.id}
            reviews={reviews}
            loading={reviewsLoading}
            currentUserId={currentUser?.id}
            onLoginRequired={() => {
              toast.info('Inicia sesión para escribir una reseña');
              onLoginRequired?.();
            }}
            onSubmit={handleReviewSubmit}
            onDelete={handleReviewDelete}
          />
        </div>

        {/* ── También te puede interesar ── */}
        {related.length > 0 && (
          <div className="mt-20 pt-10 border-t border-stone-100">
            <div className="flex items-end justify-between mb-8">
              <h2 className="text-[22px] font-light text-stone-900" style={{ fontFamily: "'Playfair Display', serif" }}>
                También te puede interesar
              </h2>
              <span className="text-[11px] text-stone-400">{related.length} producto{related.length !== 1 ? 's' : ''}</span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-5">
              {related.map(rp => {
                const rpSaved = isProductSaved(rp.id);
                return (
                  <div key={rp.id}
                    className="group flex flex-col bg-white rounded-2xl border border-stone-100 overflow-hidden hover:border-stone-200 hover:shadow-sm transition-all duration-300 cursor-pointer"
                    onClick={() => onNavigateTo(rp)}
                  >
                    {/* Imagen con overlay interactivo */}
                    <div className="relative overflow-hidden bg-white aspect-[3/4]">
                      <motion.img
                        whileHover={{ scale: 1.05 }} transition={{ duration: 0.45 }}
                        src={getProductImage(rp)} alt={rp.name}
                        className="w-full h-full object-contain p-4"
                        loading="lazy"
                        decoding="async"
                      />
                      {/* Overlay hover */}
                      <motion.div
                        initial={{ opacity: 0 }} whileHover={{ opacity: 1 }}
                        className="absolute inset-0 bg-black/20 flex items-center justify-center gap-2"
                      >
                        <div className="p-2.5 bg-white rounded-full shadow-md text-stone-700">
                          <Eye className="w-4 h-4" strokeWidth={1.5} />
                        </div>
                      </motion.div>
                      {/* Corazón */}
                      <button
                        onClick={e => { e.stopPropagation(); onToggleSave(rp.id, rp.name); }}
                        className={`absolute top-3 right-3 p-2 rounded-full shadow transition-all ${
                          rpSaved ? 'bg-rose-500 text-white' : 'bg-white text-stone-400 opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        <Heart className={`w-3.5 h-3.5 ${rpSaved ? 'fill-current' : ''}`} strokeWidth={1.5} />
                      </button>
                    </div>
                    {/* Info */}
                    <div className="flex flex-col flex-1 p-4">
                      <p className="text-[9px] tracking-[0.2em] uppercase text-stone-400 mb-1">{rp.category_name}</p>
                      <h3 className="text-[13.5px] font-medium text-stone-900 mb-2 leading-snug">{rp.name}</h3>
                      <div className="flex items-center gap-1.5 mb-3">
                        <Stars n={Math.round(rp.rating_average ?? 0)} size="w-3 h-3" />
                        <span className="text-[9px] text-stone-400">
                          {rp.rating_average !== null ? rp.rating_average.toFixed(1) : 'Nuevo'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between mt-auto pt-3 border-t border-stone-100">
                        <span className="text-sm font-semibold text-stone-900">
                          {formatPrice(rp.price, rp.currency ?? 'COP')}
                        </span>
                        <motion.button
                          whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}
                          onClick={e => { e.stopPropagation(); onAddToCart(rp); }}
                          className="flex items-center gap-1 px-3 py-1.5 text-white text-[10px] font-semibold rounded-lg"
                          style={{ backgroundColor: OLIVE }}
                        >
                          <ShoppingBag className="w-3 h-3" strokeWidth={1.5} />
                          Añadir
                        </motion.button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}

/* ── Props ── */
interface ProductCatalogProps {
  onLoginRequired?: () => void;
}

/* ── Fila de productos que se desplaza sola (solo diseño) ──
   Avanza despacio y en bucle; se pausa al pasar el mouse o tocarla, y se puede
   mover con el dedo, el trackpad o las flechas. Si los productos caben en
   pantalla, no se mueve. Respeta "reducir movimiento" del sistema. */
const AUTO_SCROLL_SPEED = 0.45; // px por cuadro (~27 px/s)

function AutoScrollRow({ children }: { children: React.ReactNode }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const posRef = useRef(0);
  const pausedRef = useRef(false);
  const resumeTimer = useRef<number | null>(null);
  const [loop, setLoop] = useState(false);

  // ¿Hace falta moverse? Solo si los productos no caben en el ancho visible.
  useEffect(() => {
    const track = trackRef.current;
    const group = groupRef.current;
    if (!track || !group) return;
    const measure = () => setLoop(group.scrollWidth > track.clientWidth + 8);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    observer.observe(group);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || !loop) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    posRef.current = track.scrollLeft;
    const step = () => {
      const group = groupRef.current;
      if (group && !pausedRef.current && !document.hidden) {
        // Si el usuario movió la fila a mano, continuamos desde ahí.
        if (Math.abs(track.scrollLeft - posRef.current) > 2) posRef.current = track.scrollLeft;
        posRef.current += AUTO_SCROLL_SPEED;
        const half = group.offsetWidth; // ancho de un juego completo de cards
        if (posRef.current >= half) posRef.current -= half;
        track.scrollLeft = posRef.current;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [loop]);

  useEffect(() => () => {
    if (resumeTimer.current) window.clearTimeout(resumeTimer.current);
  }, []);

  const pause = () => {
    pausedRef.current = true;
    if (resumeTimer.current) window.clearTimeout(resumeTimer.current);
  };
  const resumeSoon = (ms = 2500) => {
    if (resumeTimer.current) window.clearTimeout(resumeTimer.current);
    resumeTimer.current = window.setTimeout(() => {
      pausedRef.current = false;
      if (trackRef.current) posRef.current = trackRef.current.scrollLeft;
    }, ms);
  };
  const nudge = (dir: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    pause();
    track.scrollBy({ left: dir * Math.min(track.clientWidth * 0.8, 560), behavior: 'smooth' });
    resumeSoon(3500);
  };

  return (
    <div className="relative group/row">
      <div className="pointer-events-none absolute left-0 top-0 bottom-0 z-10 w-10 bg-gradient-to-r from-white to-transparent" />
      <div className="pointer-events-none absolute right-0 top-0 bottom-0 z-10 w-10 bg-gradient-to-l from-white to-transparent" />

      {loop && (
        <>
          <button
            type="button"
            onClick={() => nudge(-1)}
            aria-label="Anteriores"
            className="hidden md:flex absolute left-1 top-1/2 -translate-y-1/2 z-20 h-10 w-10 items-center justify-center rounded-full bg-white shadow-md opacity-0 group-hover/row:opacity-100 transition-opacity hover:scale-105"
            style={{ color: OLIVE }}
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={2} />
          </button>
          <button
            type="button"
            onClick={() => nudge(1)}
            aria-label="Siguientes"
            className="hidden md:flex absolute right-1 top-1/2 -translate-y-1/2 z-20 h-10 w-10 items-center justify-center rounded-full bg-white shadow-md opacity-0 group-hover/row:opacity-100 transition-opacity hover:scale-105"
            style={{ color: OLIVE }}
          >
            <ChevronRight className="h-4 w-4" strokeWidth={2} />
          </button>
        </>
      )}

      <div
        ref={trackRef}
        onMouseEnter={pause}
        onMouseLeave={() => resumeSoon(400)}
        onTouchStart={pause}
        onTouchEnd={() => resumeSoon()}
        onWheel={() => { pause(); resumeSoon(); }}
        onFocusCapture={pause}
        onBlurCapture={() => resumeSoon()}
        className="flex overflow-x-auto py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div ref={groupRef} className="flex gap-4 pr-4 flex-shrink-0">{children}</div>
        {/* Copia para el bucle continuo (solo cuando la fila se mueve). */}
        {loop && <div className="flex gap-4 pr-4 flex-shrink-0" aria-hidden="true">{children}</div>}
      </div>
    </div>
  );
}

export function ProductCatalog({ onLoginRequired }: ProductCatalogProps = {}) {
  const { addItem } = useCart();
  const { searchQuery: globalSearchQuery } = useSearch();
  const { currentUser, toggleSaveProduct, isProductSaved } = useUser();
  const toast = useToast();

  const [categories, setCategories]       = useState<ProductCategory[]>([]);
  const [products, setProducts]           = useState<CatalogProduct[]>([]);
  const [activeCategory, setActiveCategory] = useState('all');
  const [localSearchQuery, setLocalSearchQuery] = useState('');
  const [viewMode, setViewMode]           = useState<ViewMode>('grid');
  const [selectedSizes, setSelectedSizes] = useState<Record<string, string>>({});
  const [priceRange, setPriceRange]       = useState<PriceRange>('all');
  const [collectionFilter, setCollectionFilter] = useState<CollectionFilter>('all');
  const [showFilters, setShowFilters]     = useState(false);
  const [quickViewProduct, setQuickViewProduct] = useState<CatalogProduct | null>(null);
  const [isLoading, setIsLoading]         = useState(true);
  const [error, setError]                 = useState<string | null>(null);
  const [currentPage, setCurrentPage]     = useState(1);

  const writeProductUrl = useCallback((product: CatalogProduct, mode: 'push' | 'replace' = 'push', variantId?: string | null) => {
    const url = new URL(window.location.href);
    url.pathname = '/';
    url.searchParams.set(PRODUCT_LINK_PARAM, getProductLinkKey(product));
    if (variantId) {
      url.searchParams.set(PRODUCT_VARIANT_PARAM, variantId);
    } else {
      url.searchParams.delete(PRODUCT_VARIANT_PARAM);
    }
    url.hash = 'catalogo';
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` === nextUrl) return;
    window.history[mode === 'replace' ? 'replaceState' : 'pushState']({ productId: product.id }, '', nextUrl);
    window.dispatchEvent(new Event('app:navigate'));
  }, []);

  const clearProductUrl = useCallback(() => {
    const url = new URL(window.location.href);
    url.pathname = '/';
    url.searchParams.delete(PRODUCT_LINK_PARAM);
    url.searchParams.delete(PRODUCT_VARIANT_PARAM);
    url.hash = 'catalogo';
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` === nextUrl) return;
    window.history.pushState({}, '', nextUrl);
    window.dispatchEvent(new Event('app:navigate'));
  }, []);

  const openProduct = useCallback((product: CatalogProduct, mode: 'push' | 'replace' = 'push', variantId?: string | null) => {
    setQuickViewProduct(product);
    writeProductUrl(product, mode, variantId);
  }, [writeProductUrl]);

  const closeProduct = useCallback(() => {
    setQuickViewProduct(null);
    clearProductUrl();
    window.setTimeout(() => {
      forceBodyScrollUnlock();
    }, 250);
  }, [clearProductUrl]);

  useEffect(() => {
    let isMounted = true;
    async function load() {
      setIsLoading(true); setError(null);
      try {
        const params = new URLSearchParams(window.location.search);
        const productParam = params.get(PRODUCT_LINK_PARAM);
        const [cats, prods, linkedProduct] = await Promise.all([
          getCategories(),
          getProducts({ limit: INITIAL_PRODUCTS_LIMIT, active: true, ordering: 'name' }),
          fetchLinkedProduct(productParam),
        ]);
        if (!isMounted) return;
        setCategories(cats.filter(c => c.is_active));
        setProducts(mergeProducts(prods.data.filter(p => p.is_active), [linkedProduct]));
        if (linkedProduct) {
          const variantParam = params.get(PRODUCT_VARIANT_PARAM);
          const linkedVariant = variantParam
            ? linkedProduct.variants.find(variant => variant.id === variantParam)
            : null;
          if (linkedVariant?.presentation) {
            setSelectedSizes(prev => ({ ...prev, [linkedProduct.id]: linkedVariant.presentation }));
          }
          setQuickViewProduct(linkedProduct);
          requestAnimationFrame(() => {
            document.getElementById('catalogo')?.scrollIntoView({ behavior: 'smooth' });
          });
        }
        if (prods.total > prods.data.length) {
          window.setTimeout(() => {
            getProducts({ ...PUBLIC_PRODUCT_LIST_PARAMS, limit: FULL_PRODUCTS_LIMIT })
              .then(full => {
                if (!isMounted) return;
                setProducts(mergeProducts(full.data.filter(p => p.is_active), [linkedProduct]));
              })
              .catch(() => undefined);
          }, 250);
        }
      } catch (e) {
        if (isMounted) setError(getErrorMessage(e));
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }
    load();
    return () => { isMounted = false; };
  }, []);

  useEffect(() => {
    if (products.length === 0) return;

    const syncProductFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const productParam = params.get(PRODUCT_LINK_PARAM);
      const variantParam = params.get(PRODUCT_VARIANT_PARAM);
      const linkedProduct = findProductByLink(products, productParam);
      if (linkedProduct) {
        const linkedVariant = variantParam
          ? linkedProduct.variants.find(variant => variant.id === variantParam)
          : null;
        if (linkedVariant?.presentation) {
          setSelectedSizes(prev => ({ ...prev, [linkedProduct.id]: linkedVariant.presentation }));
        }
        setQuickViewProduct(linkedProduct);
        requestAnimationFrame(() => {
          document.getElementById('catalogo')?.scrollIntoView({ behavior: 'smooth' });
        });
      } else if (!productParam) {
        setQuickViewProduct(null);
        window.setTimeout(() => {
          forceBodyScrollUnlock();
        }, 250);
      }
    };

    syncProductFromUrl();
    window.addEventListener('popstate', syncProductFromUrl);
    return () => window.removeEventListener('popstate', syncProductFromUrl);
  }, [products]);

  useEffect(() => {
    if (globalSearchQuery) setLocalSearchQuery(globalSearchQuery);
  }, [globalSearchQuery]);

  useEffect(() => {
    const applyCategory = (categoryId: string | null) => {
      if (!categoryId) return;
      setActiveCategory(categoryId);
      setLocalSearchQuery('');
      setShowFilters(false);
      sessionStorage.removeItem('catalogCategoryId');
      sessionStorage.removeItem('catalogCategoryName');
    };

    applyCategory(sessionStorage.getItem('catalogCategoryId'));

    const handleCatalogCategory = (event: Event) => {
      const detail = (event as CustomEvent<{ categoryId?: string }>).detail;
      applyCategory(detail?.categoryId ?? null);
    };

    window.addEventListener('catalog:category', handleCatalogCategory);
    return () => window.removeEventListener('catalog:category', handleCatalogCategory);
  }, []);

  useEffect(() => {
    if (activeCategory !== 'all' && categories.length > 0 &&
      !categories.some(c => c.id === activeCategory)) {
      setActiveCategory('all');
    }
  }, [activeCategory, categories]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeCategory, collectionFilter, localSearchQuery, priceRange]);

  const categoryDescendantIds = useMemo(() => {
    const childrenByParent = new Map<string, string[]>();
    categories.forEach(category => {
      if (!category.parent) return;
      childrenByParent.set(category.parent, [...(childrenByParent.get(category.parent) ?? []), category.id]);
    });

    const collect = (id: string): Set<string> => {
      const ids = new Set<string>([id]);
      (childrenByParent.get(id) ?? []).forEach(childId => {
        collect(childId).forEach(nextId => ids.add(nextId));
      });
      return ids;
    };

    return new Map(categories.map(category => [category.id, collect(category.id)]));
  }, [categories]);


  const currentProducts = useMemo(() => {
    return products.filter(product => {
      const activeCategoryIds = categoryDescendantIds.get(activeCategory) ?? new Set([activeCategory]);
      const matchCat = activeCategory === 'all' || activeCategoryIds.has(product.category_id);
      const q = localSearchQuery.trim().toLowerCase();
      const matchSearch = !q ||
        product.name.toLowerCase().includes(q) ||
        product.category_name.toLowerCase().includes(q) ||
        product.description.toLowerCase().includes(q) ||
        getProductSizes(product).some(s => s.toLowerCase().includes(q));
      const price = product.price ?? 0;
      const matchPrice =
        priceRange === 'all' ? true :
        priceRange === 'low' ? price < 25000 :
        priceRange === 'mid' ? price >= 25000 && price < 100000 :
        price >= 100000;
      const matchCol =
        collectionFilter === 'all' ? true :
        collectionFilter === 'featured' ? product.is_featured :
        isRecentProduct(product.created_at);
      return matchCat && matchSearch && matchPrice && matchCol;
    });
  }, [activeCategory, categoryDescendantIds, collectionFilter, localSearchQuery, priceRange, products]);

  const totalPages = Math.max(1, Math.ceil(currentProducts.length / PRODUCTS_PER_PAGE));
  const paginatedProducts = useMemo(() => {
    const start = (currentPage - 1) * PRODUCTS_PER_PAGE;
    return currentProducts.slice(start, start + PRODUCTS_PER_PAGE);
  }, [currentPage, currentProducts]);

  useEffect(() => {
    warmImageCache(
      paginatedProducts.map(product => {
        const sizes = getProductSizes(product);
        const selSize = selectedSizes[product.id] ?? sizes[0];
        const selVariant = product.variants.find(v => v.presentation === selSize) ?? product.variants[0];
        return getProductImage(product, selVariant);
      }),
    );
  }, [paginatedProducts, selectedSizes]);

  const pageNumbers = useMemo(() => (
    Array.from({ length: totalPages }, (_, index) => index + 1)
  ), [totalPages]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const handleAddToCart = async (product: CatalogProduct, closeModal?: boolean) => {
    if (!currentUser) {
      if (closeModal) closeProduct();
      toast.info('Inicia sesión para añadir productos al carrito');
      onLoginRequired?.();
      return;
    }
    const sizes = getProductSizes(product);
    const size  = selectedSizes[product.id] || sizes[0];
    const variant = product.variants.find(v => v.presentation === size) ?? product.variants[0];
    if (!variant) { toast.error('Este producto no tiene una variante disponible.'); return; }
    const added = await addItem({
      variantId: variant.id,
      name: product.name,
      category: product.category_name,
      size,
      price: variant.discounted_price ?? variant.current_price ?? product.price ?? 0,
      image: getProductImage(product, variant),
    });
    if (added) toast.success(`${product.name} añadido al carrito`);
    if (closeModal) closeProduct();
  };

  const handleToggleSave = (productId: string, productName: string) => {
    if (!currentUser) {
      toast.info('Inicia sesión para guardar productos');
      onLoginRequired?.();
      return;
    }
    const was = isProductSaved(productId);
    toggleSaveProduct(productId);
    toast[was ? 'info' : 'success'](was ? `${productName} eliminado de guardados` : `${productName} guardado`);
  };

  const handleSelectSize = (productId: string, size: string) => {
    setSelectedSizes(prev => ({ ...prev, [productId]: size }));
    if (quickViewProduct?.id !== productId) return;
    const variant = quickViewProduct.variants.find(item => item.presentation === size);
    writeProductUrl(quickViewProduct, 'replace', variant?.id);
  };

  /* Filas por categoría: una por categoría principal, con los productos ya
     filtrados por búsqueda/filtros. Los productos de subcategorías van en la
     fila de su categoría principal. */
  const categoryGroups = useMemo(() => {
    const byId = new Map(categories.map(c => [c.id, c]));
    const rootOf = (id: string): string => {
      let current = byId.get(id);
      const seen = new Set<string>();
      while (current?.parent && byId.has(current.parent) && !seen.has(current.id)) {
        seen.add(current.id);
        current = byId.get(current.parent);
      }
      return current?.id ?? id;
    };
    const groups = new Map<string, { id: string; name: string; products: CatalogProduct[] }>();
    for (const product of currentProducts) {
      const rootId = rootOf(product.category_id);
      const name = byId.get(rootId)?.name ?? product.category_name ?? 'Otros';
      if (!groups.has(rootId)) groups.set(rootId, { id: rootId, name, products: [] });
      groups.get(rootId)!.products.push(product);
    }
    return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  }, [categories, currentProducts]);

  /* Dibuja una card de producto (misma card de siempre) para la vista
     cuadrícula, la vista lista o las filas por categoría. */
  const renderProductCard = (product: CatalogProduct, index: number, mode: 'grid' | 'list') => {
                const sizes  = getProductSizes(product);
                const badge  = getProductBadge(product);
                const saved  = isProductSaved(product.id);
                const selSize = selectedSizes[product.id] ?? sizes[0];
                const selVariant = product.variants.find(v => v.presentation === selSize) ?? product.variants[0];
                const originalPrice = getProductOriginalPrice(product, selVariant);
                const displayedPrice = getDisplayedPrice(product, selVariant);
                const hasSelectedDiscount = getDiscountedPrice(product, selVariant) !== null;
                const availableQty = selVariant?.available_quantity ?? null;
                const minimumQty = selVariant?.minimum_quantity ?? 0;
                const isLowStock = availableQty !== null && availableQty > 0 && availableQty <= minimumQty;
                const isOutOfStock = availableQty !== null && availableQty <= 0;

                if (mode === 'list') {
                  return (
                    <motion.div
                      key={product.id}
                      initial={{ opacity: 0, x: -8 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: index * 0.03 }}
                      whileTap={{ scale: 0.99 }}
                      onClick={() => openProduct(product, 'push', selVariant?.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openProduct(product, 'push', selVariant?.id); } }}
                      className="group flex gap-4 bg-white rounded-2xl p-4 shadow-[0_12px_34px_rgba(28,25,23,0.06)] hover:shadow-[0_18px_48px_rgba(28,25,23,0.09)] active:bg-stone-50/60 transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-200 touch-manipulation"
                    >
                      <div className="w-24 h-24 rounded-xl overflow-hidden bg-white flex-shrink-0 relative">
                        <motion.img
                          whileHover={{ scale: 1.06 }} transition={{ duration: 0.4 }}
                          src={getProductImage(product, selVariant)} alt={product.name}
                          className="w-full h-full object-contain p-3"
                          loading={index < 2 ? 'eager' : 'lazy'}
                          decoding="async"
                          fetchPriority={index < 2 ? 'high' : 'auto'}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[9px] tracking-[0.22em] uppercase text-stone-400 mb-0.5">{product.category_name}</p>
                        <h3 className="text-sm font-medium text-stone-900 mb-1 leading-snug">{product.name}</h3>
                        <div className="flex items-center gap-1.5 mb-2">
                          <Stars n={Math.round(product.rating_average ?? 0)} />
                          <span className="text-[9px] text-stone-400">
                            {product.rating_average !== null ? product.rating_average.toFixed(1) : 'Nuevo'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {sizes.slice(0, 4).map(s => (
                            <button key={s}
                              onClick={e => { e.stopPropagation(); handleSelectSize(product.id, s); }}
                              className={`px-2.5 py-0.5 text-[9px] rounded-full transition-colors ${
                                selSize === s ? 'text-white' : 'bg-stone-100 text-stone-500 hover:bg-stone-200/70'
                              }`}
                              style={selSize === s ? { backgroundColor: OLIVE } : {}}
                            >{s}</button>
                          ))}
                          {sizes.length > 4 && (
                            <button
                              onClick={e => { e.stopPropagation(); openProduct(product, 'push', selVariant?.id); }}
                              className="px-2.5 py-0.5 text-[9px] rounded-full bg-stone-100 text-stone-500 hover:bg-stone-200/70 transition-colors"
                              title="Ver todas las presentaciones"
                            >+{sizes.length - 4}</button>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col items-end justify-between gap-2 flex-shrink-0">
                        {hasSelectedDiscount ? (
                          <span className="flex flex-col items-end">
                            <span className="text-[12px] font-semibold text-stone-400 line-through">
                              {formatPrice(originalPrice, product.currency ?? 'COP')}
                            </span>
                            <span className="text-[19px] font-extrabold leading-tight text-[#0F6B3A]">
                              {formatPrice(displayedPrice, product.currency ?? 'COP')}
                            </span>
                          </span>
                        ) : (
                          <span className="text-base font-semibold text-stone-900">
                            {formatPrice(displayedPrice, product.currency ?? 'COP')}
                          </span>
                        )}
                        {isLowStock && !isOutOfStock && (
                          <p className="text-[10px] font-semibold text-amber-600">¡Solo quedan {availableQty}!</p>
                        )}
                        {isOutOfStock && (
                          <p className="text-[10px] font-semibold text-red-600">Agotado</p>
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            onClick={e => { e.stopPropagation(); openProduct(product, 'push', selVariant?.id); }}
                            className="p-2 rounded-xl bg-stone-100 text-stone-500 hover:bg-stone-200/70 hover:text-stone-700 transition-all"
                          >
                            <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                          <button
                            onClick={e => { e.stopPropagation(); handleAddToCart(product); }}
                            disabled={isOutOfStock}
                            className="flex items-center gap-1.5 px-4 py-2 text-white text-[10px] tracking-wide font-medium rounded-xl transition-opacity hover:opacity-85 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                            style={{ backgroundColor: OLIVE }}
                          >
                            <ShoppingBag className="w-3 h-3" strokeWidth={1.5} />
                            {isOutOfStock ? 'Agotado' : 'Añadir'}
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  );
                }

                /* GRID CARD */
                return (
                  <motion.div
                    key={product.id}
                    initial={{ opacity: 0, y: 28 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: index * 0.04, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                    whileTap={{ scale: 0.985 }}
                    onClick={() => openProduct(product, 'push', selVariant?.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openProduct(product, 'push', selVariant?.id); } }}
                    className="group flex flex-col bg-white rounded-2xl overflow-hidden shadow-[0_12px_34px_rgba(28,25,23,0.06)] hover:shadow-[0_20px_54px_rgba(28,25,23,0.1)] active:bg-stone-50/60 transition-all duration-300 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-200 touch-manipulation"
                  >
                    {/* Imagen */}
                    <div className="relative overflow-hidden bg-white aspect-[4/5]">
                      <motion.img
                        whileHover={{ scale: 1.06 }}
                        transition={{ duration: 0.55 }}
                        src={getProductImage(product, selVariant)}
                        alt={product.name}
                        className="w-full h-full object-contain p-4"
                        loading={index < 2 ? 'eager' : 'lazy'}
                        decoding="async"
                        fetchPriority={index < 2 ? 'high' : 'auto'}
                      />

                      {/* Badge: solo se muestra cuando el producto está en oferta */}
                      {badge === 'oferta' && (
                        <div className="absolute top-3 left-3 z-10 flex items-baseline gap-1 px-3 py-1.5 md:px-3.5 rounded-full bg-[#E0103F] text-white shadow-md leading-none">
                          {getDiscountPercentage(product) !== null && (
                            <span className="text-[16px] md:text-[19px] font-extrabold tracking-tight">{`-${getDiscountPercentage(product)}%`}</span>
                          )}
                          <span className="text-[8px] md:text-[9px] font-bold tracking-wider">OFERTA</span>
                        </div>
                      )}

                      <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/0 p-2 opacity-0 pointer-events-none transition-all duration-300 group-hover:bg-black/15 group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:bg-black/15 group-focus-within:opacity-100 group-focus-within:pointer-events-auto">
                        <motion.button
                          whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }}
                          onClick={e => { e.stopPropagation(); openProduct(product, 'push', selVariant?.id); }}
                          className="p-2 md:p-3 bg-white rounded-full text-stone-700 shadow-md hover:bg-stone-50 transition-colors"
                          aria-label="Vista rápida"
                        >
                          <Eye className="w-3.5 h-3.5 md:w-4 md:h-4" strokeWidth={1.5} />
                        </motion.button>
                        <motion.button
                          whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }}
                          onClick={e => { e.stopPropagation(); handleToggleSave(product.id, product.name); }}
                          className={`p-2 md:p-3 rounded-full shadow-md transition-all ${
                            saved ? 'bg-rose-500 text-white' : 'bg-white text-stone-400 hover:bg-stone-50'
                          }`}
                          aria-label="Guardar"
                        >
                          <Heart className={`w-3.5 h-3.5 md:w-4 md:h-4 ${saved ? 'fill-current' : ''}`} strokeWidth={1.5} />
                        </motion.button>
                      </div>
                    </div>

                    {/* Info */}
                    <div className="flex flex-col flex-1 p-3">
                      <p className="text-[9px] tracking-[0.2em] uppercase text-stone-400 mb-1">
                        {product.category_name}
                      </p>
                      <h3 className="text-[13.5px] font-medium text-stone-900 leading-snug mb-2">
                        {product.name}
                      </h3>

                      {/* Stars */}
                      <div className="flex items-center gap-1.5 mb-3">
                        <Stars n={Math.round(product.rating_average ?? 0)} />
                        <span className="text-[9px] text-stone-400">
                          {product.rating_average !== null ? product.rating_average.toFixed(1) : 'Nuevo'}
                        </span>
                      </div>

                      {/* Tallas pill */}
                      <div className="flex flex-wrap gap-1.5 mb-3">
                        {sizes.slice(0, 4).map(s => (
                          <button
                            key={s}
                            onClick={e => { e.stopPropagation(); handleSelectSize(product.id, s); }}
                            className={`px-2.5 py-0.5 text-[9.5px] rounded-full transition-colors ${
                              selSize === s ? 'text-white' : 'bg-stone-100 text-stone-500 hover:bg-stone-200/70'
                            }`}
                            style={selSize === s ? { backgroundColor: OLIVE } : {}}
                          >
                            {s}
                          </button>
                        ))}
                        {sizes.length > 4 && (
                          <button
                            onClick={e => { e.stopPropagation(); openProduct(product, 'push', selVariant?.id); }}
                            className="px-2.5 py-0.5 text-[9.5px] rounded-full bg-stone-100 text-stone-500 hover:bg-stone-200/70 transition-colors"
                            title="Ver todas las presentaciones"
                          >
                            +{sizes.length - 4}
                          </button>
                        )}
                      </div>

                      {/* Indicador de stock */}
                      {isOutOfStock && (
                        <p className="text-[10px] font-semibold text-red-600 mb-2">Agotado</p>
                      )}
                      {isLowStock && !isOutOfStock && (
                        <p className="text-[10px] font-semibold text-amber-600 mb-2">
                          ¡Solo quedan {availableQty} unidades!
                        </p>
                      )}

                      {/* Precio + botón */}
                      <div className="flex flex-wrap items-center justify-between gap-2 mt-auto pt-3 border-t border-stone-100">
                        {hasSelectedDiscount ? (
                          <span className="flex flex-col">
                            <span className="text-[12px] md:text-[13px] font-semibold text-stone-400 line-through">
                              {formatPrice(originalPrice, product.currency ?? 'COP')}
                            </span>
                            <span className="text-[19px] md:text-[22px] font-extrabold leading-tight text-[#0F6B3A]">
                              {formatPrice(displayedPrice, product.currency ?? 'COP')}
                            </span>
                          </span>
                        ) : (
                          <span className="text-lg font-semibold text-stone-900">
                            {formatPrice(displayedPrice, product.currency ?? 'COP')}
                          </span>
                        )}
                        <motion.button
                          whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.96 }}
                          onClick={e => { e.stopPropagation(); handleAddToCart(product); }}
                          disabled={isOutOfStock}
                          className="flex items-center gap-1.5 px-3.5 py-2 text-white text-[10px] font-semibold rounded-xl opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto hover:opacity-85 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                          style={{ backgroundColor: OLIVE }}
                        >
                          {isOutOfStock ? 'Agotado' : 'Añadir al carrito'}
                          {!isOutOfStock && <span className="w-4 h-4 rounded-full bg-white/20 flex items-center justify-center text-[10px] font-bold leading-none flex-shrink-0">+</span>}
                        </motion.button>
                      </div>
                    </div>
                  </motion.div>
                );
  };

  return (
    <section id="catalogo" className="py-20 bg-white">
      <div className="max-w-[1400px] mx-auto px-6 md:px-10 lg:px-14">

        {/* ── HEADER editorial ── */}
        <motion.div
          initial={{ opacity: 0, y: 28 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.65 }}
          className="mb-12"
        >
          {/* Hero title */}
          <div className="grid lg:grid-cols-[1fr_auto] gap-8 items-end mb-10">
            <div>
              <p className="text-[9px] tracking-[0.4em] uppercase text-stone-400 mb-4">
                Catálogo completo
              </p>
              <h2
                className="text-[56px] md:text-[72px] lg:text-[84px] font-light text-stone-900 leading-[0.92] tracking-tight"
                style={{ fontFamily: "'Playfair Display', serif" }}
              >
                Todos los<br />
                <em style={{ fontStyle: 'italic', color: OLIVE }}>productos</em>
              </h2>
            </div>
            <p className="text-sm text-stone-400 leading-relaxed max-w-[240px] lg:mb-2">
              Descubre nuestra línea completa de cuidado capilar natural.
              Fórmulas efectivas, ingredientes conscientes y resultados que se sienten.
            </p>
          </div>

          {/* Barra búsqueda + controles */}
          <div className="flex flex-col sm:flex-row gap-3 mb-7">
            <div className="flex-1 relative">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-300" strokeWidth={1.3} />
              <input
                type="search"
                value={localSearchQuery}
                onChange={e => setLocalSearchQuery(e.target.value)}
                placeholder="Buscar productos..."
                className="w-full pl-11 pr-4 py-3 bg-white border border-stone-200 rounded-xl text-base sm:text-[13px] text-stone-700 placeholder:text-stone-300 focus:outline-none focus:border-stone-400 transition-colors"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowFilters(!showFilters)}
                className={`flex items-center gap-2 px-4 py-3 text-[11px] tracking-[0.12em] uppercase font-medium border rounded-xl transition-all ${
                  showFilters
                    ? 'text-white border-transparent'
                    : 'border-stone-200 text-stone-500 hover:border-stone-400 bg-white'
                }`}
                style={showFilters ? { backgroundColor: OLIVE } : {}}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
                Filtros
              </button>
              <div className="flex gap-1">
                {(['grid', 'list'] as ViewMode[]).map(mode => (
                  <button
                    key={mode}
                    onClick={() => setViewMode(mode)}
                    className={`p-3 rounded-xl border transition-all ${
                      viewMode === mode
                        ? 'text-white border-transparent'
                        : 'border-stone-200 text-stone-400 hover:border-stone-300 bg-white'
                    }`}
                    style={viewMode === mode ? { backgroundColor: OLIVE } : {}}
                  >
                    {mode === 'grid'
                      ? <Grid className="w-4 h-4" strokeWidth={1.5} />
                      : <List className="w-4 h-4" strokeWidth={1.5} />
                    }
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Panel filtros desplegable */}
          <AnimatePresence>
            {showFilters && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden mb-5"
              >
                <div className="grid sm:grid-cols-2 gap-6 p-6 bg-white rounded-2xl border border-stone-200">
                  <div>
                    <p className="text-[9px] tracking-[0.24em] uppercase text-stone-400 mb-3">Precio</p>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { value: 'all', label: 'Todos' },
                        { value: 'low', label: '< $25k' },
                        { value: 'mid', label: '$25k – $100k' },
                        { value: 'high', label: '> $100k' },
                      ].map(o => (
                        <button key={o.value}
                          onClick={() => setPriceRange(o.value as PriceRange)}
                          className={`px-3.5 py-1.5 text-[11px] border rounded-lg transition-all ${
                            priceRange === o.value
                              ? 'text-white border-transparent'
                              : 'border-stone-200 text-stone-500 hover:border-stone-400'
                          }`}
                          style={priceRange === o.value ? { backgroundColor: OLIVE } : {}}
                        >
                          {o.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-[9px] tracking-[0.24em] uppercase text-stone-400 mb-3">Colección</p>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { value: 'all', label: 'Todos' },
                        { value: 'featured', label: 'Destacados' },
                        { value: 'recent', label: 'Novedades' },
                      ].map(o => (
                        <button key={o.value}
                          onClick={() => setCollectionFilter(o.value as CollectionFilter)}
                          className={`px-3.5 py-1.5 text-[11px] border rounded-lg transition-all ${
                            collectionFilter === o.value
                              ? 'text-white border-transparent'
                              : 'border-stone-200 text-stone-500 hover:border-stone-400'
                          }`}
                          style={collectionFilter === o.value ? { backgroundColor: OLIVE } : {}}
                        >
                          {o.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

        </motion.div>

        {/* ── SKELETON loading ── */}
        {isLoading && (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="bg-white rounded-2xl overflow-hidden border border-stone-100">
                <div className="aspect-[3/4] bg-stone-100 animate-pulse" />
                <div className="p-4 space-y-3">
                  <div className="h-2 w-16 bg-stone-100 animate-pulse rounded" />
                  <div className="h-4 w-3/4 bg-stone-100 animate-pulse rounded" />
                  <div className="h-3 w-24 bg-stone-100 animate-pulse rounded" />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── ERROR ── */}
        {!isLoading && error && (
          <div className="text-center py-20">
            <Package className="w-10 h-10 mx-auto mb-4 text-stone-300" strokeWidth={1} />
            <p className="text-sm text-stone-400">{error}</p>
          </div>
        )}

        {/* ── Resultado búsqueda ── */}
        {!isLoading && !error && localSearchQuery && (
          <p className="text-[11px] text-stone-400 mb-5">
            {currentProducts.length} resultado{currentProducts.length !== 1 ? 's' : ''} para «{localSearchQuery}»
          </p>
        )}

        {/* ── FILAS POR CATEGORÍA (vista cuadrícula) ── */}
        {!isLoading && !error && viewMode === 'grid' && (
          <div className="space-y-14">
            {activeCategory !== 'all' && (
              <button
                type="button"
                onClick={() => setActiveCategory('all')}
                className="text-[11px] font-semibold uppercase tracking-[0.16em] text-stone-500 hover:text-stone-900 transition-colors"
              >
                ← Ver todas las categorías
              </button>
            )}
            {categoryGroups.map(group => (
              <section key={group.id}>
                <div className="flex items-end justify-between gap-4 mb-5">
                  <div>
                    <p className="text-[10px] tracking-[0.34em] uppercase text-stone-400 mb-2">
                      {group.products.length} producto{group.products.length !== 1 ? 's' : ''}
                    </p>
                    <h3
                      className="text-[34px] sm:text-[44px] md:text-[56px] font-light leading-none text-stone-900"
                      style={{ fontFamily: "'Playfair Display', serif" }}
                    >
                      {group.name}
                    </h3>
                  </div>
                  <div className="hidden sm:block h-px flex-1 mb-3 bg-gradient-to-r from-stone-200 to-transparent" />
                </div>
                <AutoScrollRow>
                  {group.products.map((product, index) => (
                    <div key={product.id} className="w-[210px] sm:w-[235px] md:w-[260px] flex-shrink-0 flex">
                      <div className="w-full [&>*]:h-full">{renderProductCard(product, index, 'grid')}</div>
                    </div>
                  ))}
                </AutoScrollRow>
              </section>
            ))}
          </div>
        )}

        {/* ── LISTA (igual que antes, con paginación) ── */}
        {!isLoading && !error && viewMode === 'list' && (
          <AnimatePresence mode="wait">
            <motion.div
              key={`${activeCategory}-${viewMode}-${currentPage}`}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.3 }}
              className={viewMode === 'grid'
                ? 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3'
                : 'flex flex-col gap-3'
              }
            >
              {paginatedProducts.map((product, index) => renderProductCard(product, index, viewMode))}
            </motion.div>
          </AnimatePresence>
        )}

        {/* ── Paginacion (solo vista lista) ── */}
        {!isLoading && !error && viewMode === 'list' && currentProducts.length > PRODUCTS_PER_PAGE && (
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-between gap-4">
            <p className="text-[11px] text-stone-400">
              Mostrando {(currentPage - 1) * PRODUCTS_PER_PAGE + 1}-{Math.min(currentPage * PRODUCTS_PER_PAGE, currentProducts.length)} de {currentProducts.length} productos
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setCurrentPage(page => Math.max(1, page - 1))}
                disabled={currentPage === 1}
                className="p-2.5 rounded-xl border border-stone-200 bg-white text-stone-500 transition-all hover:border-stone-400 hover:text-stone-800 disabled:opacity-35 disabled:hover:border-stone-200 disabled:hover:text-stone-500"
                aria-label="Pagina anterior"
              >
                <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
              </button>
              <div className="flex items-center gap-1">
                {pageNumbers.map(page => {
                  const active = currentPage === page;
                  return (
                    <button
                      key={page}
                      type="button"
                      onClick={() => setCurrentPage(page)}
                      className={`min-w-10 h-10 rounded-xl border text-[12px] font-medium transition-all ${
                        active
                          ? 'text-white border-transparent'
                          : 'border-stone-200 bg-white text-stone-500 hover:border-stone-400 hover:text-stone-800'
                      }`}
                      style={active ? { backgroundColor: OLIVE } : {}}
                      aria-current={active ? 'page' : undefined}
                    >
                      {page}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}
                disabled={currentPage === totalPages}
                className="p-2.5 rounded-xl border border-stone-200 bg-white text-stone-500 transition-all hover:border-stone-400 hover:text-stone-800 disabled:opacity-35 disabled:hover:border-stone-200 disabled:hover:text-stone-500"
                aria-label="Pagina siguiente"
              >
                <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        )}

        {/* ── Empty state ── */}
        {!isLoading && !error && currentProducts.length === 0 && (
          <div className="text-center py-20">
            <Search className="w-10 h-10 mx-auto mb-4 text-stone-200" strokeWidth={1} />
            <p className="text-sm text-stone-400">No se encontraron productos</p>
          </div>
        )}
      </div>

      {/* ── PÁGINA DE PRODUCTO ── */}
      <AnimatePresence>
        {quickViewProduct && (
          <ProductPage
            product={quickViewProduct}
            allProducts={products}
            selectedSizes={selectedSizes}
            onSelectSize={handleSelectSize}
            onAddToCart={handleAddToCart}
            onToggleSave={handleToggleSave}
            isSaved={isProductSaved(quickViewProduct.id)}
            onClose={closeProduct}
            isProductSaved={isProductSaved}
            onNavigateTo={p => openProduct(p)}
            onLoginRequired={onLoginRequired}
          />
        )}
      </AnimatePresence>
    </section>
  );
}
