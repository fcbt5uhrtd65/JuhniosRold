import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ShoppingBag, Heart, Star, X, Eye,
  ChevronLeft, ChevronRight, ChevronUp, ChevronDown,
  Minus, Plus, Truck, ShieldCheck, Leaf,
} from 'lucide-react';
import { useCart } from '../contexts/CartContext';
import { useUser } from '../contexts/UserContext';
import { useToast } from '../contexts/ToastContext';
import {
  getAllProducts,
  getFeaturedProducts,
  type Product as CatalogProduct,
} from '../services/products.service';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { NavigationBar } from './NavigationBar';

const OLIVE = '#2D3A1F';
const FALLBACK_PRODUCT_IMAGE = 'https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b?w=900&q=85';

interface Product {
  id: string;
  slug: string;
  name: string;
  category: string;
  shortDesc: string;
  price: string;
  priceValue: number;
  originalPriceValue: number | null;
  discountPercent: number | null;
  currency: string;
  rating: number;
  reviews: number;
  badge: 'top' | 'nuevo' | 'pocas' | 'oferta';
  images: string[];
  imageItems: Array<{ src: string; size: string | null; variantId?: string }>;
  siblingVariantItems: Array<{ src: string; size: string | null; variantId?: string }>;
  sizes?: string[];
  variants?: CatalogProduct['variants'];
  description?: string;
  benefits?: string[];
  ingredients?: string[];
  howToUse?: string;
  stock?: number;
}

function formatPrice(value: number | null): string {
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(value ?? 0);
}

const STOCK_DISPLAY_CAP = 1000;

function formatStockLabel(quantity: number): string {
  if (quantity > STOCK_DISPLAY_CAP) return `+${STOCK_DISPLAY_CAP.toLocaleString('es-CO')} disponibles`;
  return `${Math.floor(quantity).toLocaleString('es-CO')} disponible${quantity === 1 ? '' : 's'}`;
}

function splitTextList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(item => String(item).trim()).filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(/[,;|]/)
      .map(item => item.trim())
      .filter(Boolean);
  }

  return [];
}

function pickVariantList(product: CatalogProduct, keys: string[]): string[] {
  const wanted = keys.map(key => key.toLowerCase());
  for (const variant of product.variants) {
    for (const [key, value] of Object.entries(variant.attributes ?? {})) {
      if (wanted.includes(key.toLowerCase())) {
        const list = splitTextList(value);
        if (list.length > 0) return list;
      }
    }
  }
  return [];
}

function pickVariantText(product: CatalogProduct, keys: string[]): string {
  const wanted = keys.map(key => key.toLowerCase());
  for (const variant of product.variants) {
    for (const [key, value] of Object.entries(variant.attributes ?? {})) {
      if (wanted.includes(key.toLowerCase()) && typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
  }
  return '';
}

function buildShortDescription(description: string): string {
  const clean = description.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Producto disponible en nuestro catálogo.';
  return clean.length > 110 ? `${clean.slice(0, 107).trim()}...` : clean;
}

function warmImageCache(urls: string[]): void {
  urls.filter(Boolean).slice(0, 5).forEach(src => {
    const image = new Image();
    image.decoding = 'async';
    image.src = src;
  });
}

function productBadge(product: CatalogProduct): Product['badge'] {
  if (product.active_promotion || product.variants.some(variant => variant.active_promotion)) return 'oferta';
  const createdAt = new Date(product.created_at).getTime();
  const daysSinceCreated = Number.isFinite(createdAt)
    ? (Date.now() - createdAt) / (1000 * 60 * 60 * 24)
    : 999;

  if (daysSinceCreated <= 45) return 'nuevo';
  return product.is_featured ? 'top' : 'top';
}

function mapCatalogProduct(product: CatalogProduct): Product {
  const promoVariant = product.variants.find(variant => variant.discounted_price != null);
  const discountedPrice = promoVariant?.discounted_price ?? null;
  const displayPrice = discountedPrice ?? product.price ?? 0;
  const originalPriceValue = discountedPrice != null ? (promoVariant?.current_price ?? product.price ?? null) : null;
  const rawPercent = discountedPrice != null && originalPriceValue
    ? Math.round(((originalPriceValue - discountedPrice) / originalPriceValue) * 100)
    : null;
  // Solo porcentajes válidos (1–99); evita mostrar valores como --179%.
  const discountPercent = rawPercent !== null && rawPercent > 0 && rawPercent < 100 ? rawPercent : null;
  const imageItems: Product['imageItems'] = [];
  const seen = new Set<string>();
  const addImage = (src: string | null | undefined, size: string | null, variantId?: string) => {
    if (!src || seen.has(src)) return;
    seen.add(src);
    imageItems.push({ src, size, variantId });
  };

  const firstVariant = product.variants[0];
  const firstVariantImages = [...(firstVariant?.images ?? [])].sort((a, b) =>
    a.is_primary === b.is_primary ? a.position - b.position : a.is_primary ? -1 : 1,
  );
  if (firstVariantImages.length > 0) {
    firstVariantImages.forEach(img => addImage(img.image, firstVariant?.presentation ?? null, firstVariant?.id));
  } else {
    addImage(firstVariant?.image_url, firstVariant?.presentation ?? null, firstVariant?.id);
  }
  if (imageItems.length === 0) {
    addImage(product.primary_image, null);
  }
  if (imageItems.length === 0) {
    addImage(FALLBACK_PRODUCT_IMAGE, null);
  }

  const images = imageItems.map(item => item.src);

  const siblingVariantItems: Product['imageItems'] = [];
  if (product.variants.length > 1) {
    const seenPresentation = new Set<string>();
    product.variants.forEach(variant => {
      if (seenPresentation.has(variant.presentation)) return;
      seenPresentation.add(variant.presentation);
      const primaryImage = [...variant.images].sort((a, b) => (a.is_primary === b.is_primary ? a.position - b.position : a.is_primary ? -1 : 1))[0];
      const src = primaryImage?.image || variant.image_url || FALLBACK_PRODUCT_IMAGE;
      siblingVariantItems.push({ src, size: variant.presentation, variantId: variant.id });
    });
  }

  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    category: product.category_name,
    shortDesc: buildShortDescription(product.description),
    price: formatPrice(displayPrice),
    priceValue: displayPrice,
    originalPriceValue,
    discountPercent,
    currency: product.currency ?? 'COP',
    rating: product.rating_average ?? 5,
    reviews: product.rating_count,
    badge: productBadge(product),
    images,
    imageItems,
    siblingVariantItems,
    sizes: product.sizes,
    variants: product.variants,
    description: product.description,
    benefits: pickVariantList(product, ['benefits', 'beneficios', 'beneficio']),
    ingredients: pickVariantList(product, ['ingredients', 'ingredientes', 'ingrediente']),
    howToUse: pickVariantText(product, ['how_to_use', 'modo_de_uso', 'modoDeUso', 'modo_uso']),
  };
}

/**
 * Distancia circular más corta entre dos índices (mismo patrón que VideoRodillo),
 * para que el carrusel "envuelva" sin saltos largos al pasar del último al primero.
 */
function circularOffset(index: number, active: number, length: number): number {
  const raw = index - active;
  if (raw > length / 2) return raw - length;
  if (raw < -length / 2) return raw + length;
  return raw;
}

function Stars({ rating }: { rating: number }) {
  return (
    <div className="flex items-center gap-0.5">
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i}
          className={`w-3 h-3 ${i < Math.round(rating) ? 'fill-amber-400 text-amber-400' : 'fill-stone-200 text-stone-200'}`}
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
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="pb-4 text-[12.5px] text-stone-500 leading-relaxed">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ── Página de producto completa (overlay full-screen) ── */
function ProductPage({
  product,
  allProducts,
  selectedSizes,
  onSelectSize,
  onAddToCart,
  onToggleSave,
  isSaved,
  isProductSavedFn,
  onClose,
  onNavigateTo,
  onLoginRequired,
}: {
  product: Product;
  allProducts: Product[];
  selectedSizes: Record<string, string>;
  onSelectSize: (id: string, size: string) => void;
  onAddToCart: (p: Product) => void;
  onToggleSave: (id: string, name: string) => void;
  isSaved: boolean;
  isProductSavedFn: (id: string) => boolean;
  onClose: () => void;
  onNavigateTo: (p: Product) => void;
  onLoginRequired?: () => void;
}) {
  const [activeImg, setActiveImg] = useState(0);
  const [qty, setQty] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sizes = product.sizes ?? [];
  const selSize = selectedSizes[product.id] ?? sizes[0] ?? '';
  const selectedVariant = product.variants?.find(v => v.presentation === selSize) ?? product.variants?.[0];
  const selectedPrice = selectedVariant?.discounted_price ?? selectedVariant?.current_price ?? product.priceValue;
  // Oferta de la presentación seleccionada: precio normal tachado + % de descuento.
  const selectedOriginal = selectedVariant?.discounted_price != null ? selectedVariant.current_price : null;
  const selectedDiscount = selectedOriginal && selectedOriginal > 0
    ? Math.round(((selectedOriginal - selectedPrice) / selectedOriginal) * 100)
    : null;
  const hasSelectedOffer = selectedOriginal != null && selectedDiscount != null && selectedDiscount > 0 && selectedDiscount < 100;

  // Fotos de la variante/presentación seleccionada (carrusel principal): no mezcla
  // fotos de otras presentaciones, solo genéricas del producto + la propia de esa variante.
  const gallery = (() => {
    const items: Product['imageItems'] = [];
    const seen = new Set<string>();
    const add = (src: string | null | undefined, size: string | null, variantId?: string) => {
      if (!src || seen.has(src)) return;
      seen.add(src);
      items.push({ src, size, variantId });
    };
    const variantImages = [...(selectedVariant?.images ?? [])].sort((a, b) =>
      a.is_primary === b.is_primary ? a.position - b.position : a.is_primary ? -1 : 1,
    );
    if (variantImages.length > 0) {
      variantImages.forEach(img => add(img.image, selSize || null, selectedVariant?.id));
    } else {
      add(selectedVariant?.image_url, selSize || null, selectedVariant?.id);
    }
    if (items.length === 0) product.images.forEach(src => add(src, null));
    return items;
  })();
  const images = gallery.map(item => item.src);

  // Miniaturas de variantes hermanas (barra lateral): una por presentación distinta.
  const siblingThumbnails = product.siblingVariantItems;

  const related = allProducts.filter(p => p.id !== product.id && p.category === product.category).slice(0, 3);

  useEffect(() => {
    setActiveImg(0);
    setQty(1);
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [product.id]);

  useEffect(() => {
    if (activeImg >= images.length) setActiveImg(0);
  }, [activeImg, images.length]);

  const activateGalleryImage = (index: number) => {
    const safeIndex = ((index % images.length) + images.length) % images.length;
    setActiveImg(safeIndex);
  };

  useBodyScrollLock(true);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      ref={scrollRef}
      className="fixed inset-0 z-[80] bg-white overflow-y-auto"
    >
      <NavigationBar variant="solid" onLoginClick={onLoginRequired} onNavigateClick={onClose} />
      <div className="h-[78px] sm:h-[90px]" />

      {/* Breadcrumb + cerrar */}
      <div className="sticky top-[78px] sm:top-[90px] z-30 bg-white/95 backdrop-blur-sm border-b border-stone-100 px-6 md:px-10 lg:px-16 py-3 flex items-center justify-between">
        <nav className="flex items-center gap-1.5 text-[11.5px] text-stone-400">
          <button onClick={onClose} className="hover:text-stone-700 transition-colors">Inicio</button>
          <ChevronRight className="w-3 h-3" strokeWidth={1.5} />
          <span className="text-stone-500">{product.category}</span>
          <ChevronRight className="w-3 h-3" strokeWidth={1.5} />
          <span className="text-stone-800 font-medium">{product.name}</span>
        </nav>
        <motion.button
          whileTap={{ scale: 0.92 }}
          onClick={onClose}
          className="p-2 rounded-full hover:bg-stone-100 active:bg-stone-100 transition-colors text-stone-400 hover:text-stone-700 touch-manipulation"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </motion.button>
      </div>

      <div className="max-w-[1160px] mx-auto px-6 md:px-10 lg:px-16 py-10">
        <div className="grid lg:grid-cols-[auto_1fr_380px] gap-6 lg:gap-8 items-start">

          {/* Thumbnails verticales */}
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
                  className={`w-[100px] h-[100px] rounded-xl overflow-hidden border-2 bg-white transition-all flex-shrink-0 ${
                    isActive ? 'border-stone-800 shadow-sm' : 'border-stone-200 opacity-55 hover:opacity-100 hover:border-stone-400'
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

          {/* Imagen principal */}
          <div className="relative rounded-2xl overflow-hidden bg-white" style={{ aspectRatio: '3/4' }}>
            <AnimatePresence mode="wait">
              <motion.img
                key={activeImg}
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
            {/* Flechas móvil */}
            <button onClick={() => activateGalleryImage(activeImg - 1)}
              className="lg:hidden absolute left-3 top-1/2 -translate-y-1/2 p-2 bg-white/80 rounded-full shadow">
              <ChevronLeft className="w-4 h-4 text-stone-600" strokeWidth={1.5} />
            </button>
            <button onClick={() => activateGalleryImage(activeImg + 1)}
              className="lg:hidden absolute right-3 top-1/2 -translate-y-1/2 p-2 bg-white/80 rounded-full shadow">
              <ChevronRight className="w-4 h-4 text-stone-600" strokeWidth={1.5} />
            </button>
            {/* Dots */}
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex gap-2">
              {images.map((_, i) => (
                <button key={i} onClick={() => activateGalleryImage(i)}
                  className={`rounded-full transition-all duration-300 ${activeImg === i ? 'w-6 h-1.5 bg-stone-700' : 'w-1.5 h-1.5 bg-stone-300'}`}
                />
              ))}
            </div>
          </div>

          {/* Panel derecho */}
          <div className="flex flex-col">
            <p className="text-[10px] tracking-[0.28em] uppercase text-stone-400 mb-2">{product.category}</p>
            <h1 className="text-[32px] font-light text-stone-900 leading-tight mb-3" style={{ fontFamily: 'var(--font-display)' }}>
              {product.name}
            </h1>
            <p className="text-[13px] text-stone-500 leading-relaxed mb-4">{product.shortDesc}</p>

            {/* Estrellas */}
            <div className="flex items-center gap-2 mb-5">
              <div className="flex gap-0.5">
                {Array.from({ length: 5 }, (_, i) => (
                  <Star key={i} className={`w-3.5 h-3.5 ${i < Math.round(product.rating) ? 'fill-amber-400 text-amber-400' : 'fill-stone-200 text-stone-200'}`} strokeWidth={0} />
                ))}
              </div>
              <span className="text-[11.5px] text-stone-500">({product.reviews} reseñas)</span>
            </div>

            {hasSelectedOffer ? (
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-2">
                  <span className="inline-flex items-baseline gap-1 rounded-full bg-[#E0103F] px-3 py-1 text-white leading-none shadow-sm">
                    <span className="text-[16px] font-extrabold tracking-tight">-{selectedDiscount}%</span>
                    <span className="text-[9px] font-bold tracking-wider">OFERTA</span>
                  </span>
                  <span className="rounded-full bg-rose-50 px-3 py-1 text-[11px] font-semibold text-[#E0103F]">
                    Ahorras ${formatPrice(selectedOriginal! - selectedPrice)}
                  </span>
                </div>
                <div className="flex items-baseline gap-3">
                  <span className="text-[16px] font-semibold text-stone-400 line-through">${formatPrice(selectedOriginal)}</span>
                  <span className="text-[32px] font-extrabold leading-none text-[#0F6B3A]">${formatPrice(selectedPrice)}</span>
                  <span className="text-xs text-stone-400 font-normal">COP</span>
                </div>
              </div>
            ) : (
              <p className="text-[28px] font-semibold text-stone-900 mb-6">${formatPrice(selectedPrice)} <span className="text-xs text-stone-400 font-normal">COP</span></p>
            )}
            <div className="w-full h-px bg-stone-100 mb-6" />

            {/* Tallas */}
            {sizes.length > 0 && (
              <div className="mb-5">
                <p className="text-[9.5px] tracking-[0.28em] uppercase text-stone-500 font-semibold mb-3">Tamaño</p>
                <div className="flex flex-wrap gap-2">
                  {sizes.map(size => (
                    <button key={size}
                      onClick={() => onSelectSize(product.id, size)}
                      className={`px-4 py-2 text-[12.5px] rounded-lg border transition-all font-semibold ${
                        selSize === size ? 'border-[#2D3A1F] bg-[#2D3A1F] text-white shadow-sm' : 'border-stone-200 text-stone-500 hover:border-stone-400'
                      }`}
                      aria-pressed={selSize === size}
                    >{size}</button>
                  ))}
                </div>
              </div>
            )}

            {selectedVariant?.available_quantity !== null && selectedVariant?.available_quantity !== undefined && (
              <p className={`text-[11.5px] mb-5 ${selectedVariant.available_quantity <= 0 ? 'text-red-600 font-semibold' : 'text-stone-500'}`}>
                {selectedVariant.available_quantity <= 0 ? 'Agotado' : `Stock: ${formatStockLabel(selectedVariant.available_quantity)}`}
              </p>
            )}

            {/* Cantidad */}
            <div className="mb-6">
              <p className="text-[9.5px] tracking-[0.28em] uppercase text-stone-500 font-semibold mb-3">Cantidad</p>
              <div className="flex items-center border border-stone-200 rounded-xl w-fit overflow-hidden">
                <button onClick={() => setQty(q => Math.max(1, q - 1))} className="px-4 py-3 text-stone-500 hover:text-stone-900 hover:bg-stone-50 transition-colors">
                  <Minus className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
                <span className="px-5 py-3 text-[13px] font-medium text-stone-800 border-x border-stone-200 min-w-[52px] text-center">{qty}</span>
                <button onClick={() => setQty(q => q + 1)} className="px-4 py-3 text-stone-500 hover:text-stone-900 hover:bg-stone-50 transition-colors">
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            </div>

            {/* Botones */}
            <div className="flex gap-2 mb-6">
              <motion.button
                whileHover={{ opacity: 0.88 }} whileTap={{ scale: 0.97 }}
                onClick={() => onAddToCart(product)}
                className="flex-1 py-4 text-white text-[11px] tracking-[0.26em] uppercase font-semibold rounded-xl"
                style={{ backgroundColor: OLIVE }}
              >
                Añadir al carrito
              </motion.button>
              <button
                onClick={() => onToggleSave(product.id, product.name)}
                className={`p-4 rounded-xl border-2 transition-all ${isSaved ? 'bg-rose-500 border-rose-500 text-white' : 'border-stone-200 text-stone-400 hover:border-rose-300 hover:text-rose-400'}`}
              >
                <Heart className={`w-4 h-4 ${isSaved ? 'fill-current' : ''}`} strokeWidth={1.5} />
              </button>
            </div>

            {/* Trust */}
            <div className="mb-6 rounded-2xl bg-[#FAF9F6] px-5 py-4">
              {[
                { Icon: Truck,       text: 'Envíos a toda Colombia' },
                { Icon: ShieldCheck, text: 'Pagos seguros' },
                { Icon: Leaf,        text: 'Ingredientes naturales' },
              ].map(({ Icon, text }) => (
                <div key={text} className="flex min-h-8 items-center gap-3">
                  <Icon className="h-3.5 w-3.5 flex-shrink-0 text-stone-400" strokeWidth={1.45} />
                  <span className="text-[12px] leading-snug text-stone-600">{text}</span>
                </div>
              ))}
            </div>

            {/* Acordeones */}
            <div>
              <Accordion label="Descripción">{product.description ?? product.shortDesc}</Accordion>
              {product.benefits && product.benefits.length > 0 && (
                <Accordion label="Beneficios">
                  {product.benefits.join(', ')}
                </Accordion>
              )}
              <Accordion label="Ingredientes">
                {product.ingredients && product.ingredients.length > 0 ? product.ingredients.join(', ') : 'Fórmula con ingredientes de origen botánico seleccionados por su eficacia.'}
              </Accordion>
              <Accordion label="Modo de uso">
                {product.howToUse || 'Aplicar sobre la zona a tratar, húmeda o seca, y masajear suavemente hasta su completa absorción.'}
              </Accordion>
              <Accordion label="Envíos y devoluciones">
                Envío estándar 3–5 días hábiles. Express 24–48 h. Devoluciones gratuitas en los primeros 30 días si el producto no ha sido abierto.
              </Accordion>
            </div>
          </div>
        </div>

        {/* También te puede interesar */}
        {related.length > 0 && (
          <div className="mt-20 pt-10 border-t border-stone-100">
            <div className="flex items-end justify-between mb-8">
              <h2 className="text-[22px] font-light text-stone-900" style={{ fontFamily: 'var(--font-display)' }}>
                También te puede interesar
              </h2>
              <span className="text-[11px] text-stone-400">{related.length} producto{related.length !== 1 ? 's' : ''}</span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-5">
              {related.map(rp => {
                const rpSaved = isProductSavedFn(rp.id);
                return (
                  <div key={rp.id}
                    className="group flex flex-col bg-white rounded-2xl border border-stone-100 overflow-hidden hover:border-stone-200 hover:shadow-sm transition-all duration-300 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-300"
                    onClick={() => onNavigateTo(rp)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onNavigateTo(rp); } }}
                  >
                    <div className="relative overflow-hidden bg-white aspect-[3/4]">
                      <motion.img
                        whileHover={{ scale: 1.05 }} transition={{ duration: 0.45 }}
                        src={rp.images[0]} alt={rp.name}
                        className="w-full h-full object-contain p-4"
                        loading="lazy"
                        decoding="async"
                      />
                      {/* Overlay eye */}
                      <motion.div
                        initial={{ opacity: 0 }} whileHover={{ opacity: 1 }}
                        className="absolute inset-0 bg-black/20 flex items-center justify-center"
                      >
                        <div className="p-2.5 bg-white rounded-full shadow-md text-stone-700">
                          <Eye className="w-4 h-4" strokeWidth={1.5} />
                        </div>
                      </motion.div>
                      <button
                        onClick={e => { e.stopPropagation(); onToggleSave(rp.id, rp.name); }}
                        className={`absolute top-3 right-3 p-2 rounded-full shadow transition-all ${rpSaved ? 'bg-rose-500 text-white' : 'bg-white text-stone-400 opacity-0 group-hover:opacity-100'}`}
                      >
                        <Heart className={`w-3.5 h-3.5 ${rpSaved ? 'fill-current' : ''}`} strokeWidth={1.5} />
                      </button>
                    </div>
                    <div className="flex flex-col flex-1 p-4">
                      <p className="text-[9px] tracking-[0.2em] uppercase text-stone-400 mb-1">{rp.category}</p>
                      <h3 className="text-[13.5px] font-medium text-stone-900 mb-2 leading-snug">{rp.name}</h3>
                      <div className="flex items-center gap-1.5 mb-3">
                        <Stars rating={rp.rating} />
                        <span className="text-[9px] text-stone-400">{rp.rating} ({rp.reviews})</span>
                      </div>
                      <div className="flex items-center justify-between mt-auto pt-3 border-t border-stone-100">
                        <span className="text-[15px] font-semibold text-stone-900">${rp.price} <span className="text-[9px] text-stone-400 font-normal">COP</span></span>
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



function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return isMobile;
}

/* ── Carrusel de ofertas en arco ── */
const SALE_RED = '#E4103F';

/* Versión sin fondo de una foto del catálogo (public/images/cutouts). Si un
   producto no la tiene, se muestra su foto original sobre una tarjeta blanca. */
function OfferPhoto({ src, alt }: { src: string; alt: string }) {
  const cutout = src.includes('/images/catalog/')
    ? src.replace('/images/catalog/', '/images/cutouts/').replace(/\.png(\.webp)?$/i, '.webp')
    : null;
  const [failed, setFailed] = useState(false);

  if (!cutout || failed) {
    return <img src={src} alt={alt} draggable={false} className="h-full w-full rounded-3xl bg-white object-contain p-3 shadow-xl" />;
  }
  return (
    <img
      src={cutout}
      alt={alt}
      draggable={false}
      onError={() => setFailed(true)}
      className="h-full w-full object-contain"
      style={{ filter: 'drop-shadow(0 18px 22px rgba(60,0,15,0.28))' }}
    />
  );
}

/* Medidas del escenario según la pantalla. La referencia de computador es 1440×910. */
function useStage() {
  const measure = () => {
    const width = document.documentElement.clientWidth;
    if (width < 768) {
      const height = Math.min(width * 0.8, 340);
      return {
        mobile: true, width, scale: 1,
        stage: height + 20, boxW: width * 0.5, boxH: height, dx: width * 0.31, dy: 30,
        side: 0.5, sag: width * 0.22,
      };
    }
    const scale = Math.max(0.55, Math.min(1, width / 1440, (window.innerHeight - 260) / 650));
    return {
      mobile: false, width, scale,
      stage: 470 * scale, boxW: 280 * scale, boxH: 455 * scale, dx: 385 * scale, dy: 73 * scale,
      side: 0.7, sag: 360 * scale,
    };
  };
  const [stage, setStage] = useState(measure);
  useEffect(() => {
    const onResize = () => setStage(measure());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return stage;
}

function OffersCarousel({ products, onView, onAdd }: {
  products: Product[];
  onView: (p: Product) => void;
  onAdd: (p: Product) => void;
}) {
  // `step` crece sin volver a cero: así cada foto siempre gira en la misma dirección.
  const [step, setStep] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchStartX = useRef<number | null>(null);
  const view = useStage();
  const total = products.length;
  const wrap = (index: number) => ((index % total) + total) % total;

  useEffect(() => {
    if (total <= 1 || paused) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setTimeout(() => setStep(current => current + 1), 3800);
    return () => window.clearTimeout(timer);
  }, [step, total, paused]);

  const handleTouchStart = (event: React.TouchEvent) => {
    touchStartX.current = event.touches[0].clientX;
    setPaused(true);
  };

  const handleTouchEnd = (event: React.TouchEvent) => {
    setPaused(false);
    if (touchStartX.current === null) return;
    const delta = event.changedTouches[0].clientX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) < 40) return;
    setStep(current => current + (delta < 0 ? 1 : -1));
  };

  if (total === 0) return null;
  const current = products[wrap(step)];

  // Ángulo y radio del círculo que pasa por la foto central y las laterales.
  const angle = 2 * Math.atan(view.dy / view.dx);
  const degrees = (angle * 180) / Math.PI;
  const radius = view.dx / Math.sin(angle);
  const arcRadius = ((view.width / 2) ** 2 + view.sag ** 2) / (2 * view.sag);
  const arcTop = view.boxH * 0.36;
  const s = view.scale;
  const arrowClass =
    'flex flex-shrink-0 items-center justify-center rounded-full border border-white/80 text-white transition-colors hover:bg-white/15';
  const arrowSize = view.mobile ? 44 : Math.max(44, 54 * s);

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      style={{ touchAction: 'pan-y' }}
    >
      <div className="relative select-none" style={{ height: view.stage }}>
        {/* Arco rojo */}
        <div
          aria-hidden="true"
          className="absolute left-1/2 -translate-x-1/2 rounded-full"
          style={{ top: arcTop, width: arcRadius * 2, height: arcRadius * 2, backgroundColor: SALE_RED }}
        />
        <div
          aria-hidden="true"
          className="absolute inset-x-0"
          style={{ top: arcTop + view.sag - 1, height: 900, backgroundColor: SALE_RED }}
        />

        {[-2, -1, 0, 1, 2].map(offset => {
          const position = step + offset;
          const item = products[wrap(position)];
          const center = offset === 0;
          const hidden = Math.abs(offset) > 1 || (total === 1 && !center);
          // Inclinación final de 15°: la del giro menos una corrección.
          const tilt = offset * (15 - degrees);
          return (
            <motion.div
              key={position}
              className="absolute left-1/2 h-0 w-0"
              style={{ top: view.boxH / 2, originX: '0px', originY: `${radius}px`, zIndex: 10 - Math.abs(offset) }}
              initial={{ rotate: offset * degrees, opacity: 0 }}
              animate={{ rotate: offset * degrees, opacity: hidden ? 0 : 1 }}
              transition={{ type: 'spring', stiffness: 90, damping: 20 }}
            >
              <motion.button
                type="button"
                aria-label={center ? `Ver ${item.name}` : `Traer ${item.name} al centro`}
                tabIndex={hidden ? -1 : 0}
                onClick={() => (center ? onView(item) : setStep(position))}
                className="absolute cursor-pointer"
                style={{
                  width: view.boxW, height: view.boxH,
                  left: -view.boxW / 2, top: -view.boxH / 2,
                  pointerEvents: hidden ? 'none' : 'auto',
                }}
                initial={false}
                animate={{ rotate: tilt, scale: center ? 1 : view.side }}
                transition={{ type: 'spring', stiffness: 90, damping: 20 }}
              >
                <OfferPhoto src={item.images[0]} alt={item.name} />
                {center && item.discountPercent ? (
                  <span className="absolute left-0 top-[6%] rounded-full bg-white px-3 py-1.5 text-sm font-bold" style={{ color: SALE_RED }}>
                    -{item.discountPercent}%
                  </span>
                ) : null}
              </motion.button>
            </motion.div>
          );
        })}
      </div>

      {/* Nombre, precio y compra sobre el rojo */}
      <div className="relative z-20 flex flex-col items-center px-3 pb-6 pt-4 text-center text-white">
        <p
          className="flex min-h-[2.6em] items-center uppercase leading-snug"
          style={{ fontWeight: 300, fontSize: Math.max(13, 19 * s), letterSpacing: '0.24em' }}
        >
          {current.name}
        </p>
        <p className="flex items-baseline gap-3 leading-none" style={{ fontWeight: 600, fontSize: view.mobile ? 40 : Math.max(36, 56 * s) }}>
          {current.originalPriceValue ? (
            <span className="text-lg line-through opacity-70">${formatPrice(current.originalPriceValue)}</span>
          ) : null}
          ${current.price}
        </p>
        <div className="mt-4 flex items-center justify-center" style={{ gap: view.mobile ? 8 : 80 * s }}>
          <button type="button" aria-label="Producto anterior" onClick={() => setStep(c => c - 1)} className={arrowClass} style={{ width: arrowSize, height: arrowSize }}>
            <ChevronLeft className="h-5 w-5" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => onAdd(current)}
            className="whitespace-nowrap rounded-full bg-white px-5 py-4 uppercase transition-transform hover:scale-[1.03] sm:px-9"
            style={{ color: '#0F6B3A', fontSize: view.mobile ? 12 : 14, letterSpacing: '0.14em' }}
          >
            Añadir al carrito
          </button>
          <button type="button" aria-label="Siguiente producto" onClick={() => setStep(c => c + 1)} className={arrowClass} style={{ width: arrowSize, height: arrowSize }}>
            <ChevronRight className="h-5 w-5" strokeWidth={1.5} />
          </button>
        </div>
        <a href="#catalogo" className="mt-4 text-[15px] hover:underline" style={{ fontWeight: 300 }}>
          Ver catálogo completo →
        </a>
      </div>
    </div>
  );
}

function ProductCardSkeleton({ index }: { index: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay: index * 0.08 }}
      className="bg-white rounded-2xl border border-stone-100 overflow-hidden"
    >
      <div className="aspect-[3/4] bg-stone-100 animate-pulse" />
      <div className="p-3.5 space-y-3">
        <div className="h-3 w-24 bg-stone-100 rounded animate-pulse" />
        <div className="h-4 w-3/4 bg-stone-100 rounded animate-pulse" />
        <div className="h-3 w-full bg-stone-100 rounded animate-pulse" />
        <div className="h-8 w-full bg-stone-100 rounded animate-pulse" />
      </div>
    </motion.div>
  );
}

/* ── Componente principal ── */
export function PowerProducts({ onLoginRequired }: { onLoginRequired?: () => void } = {}) {
  const { currentUser, toggleSaveProduct, isProductSaved } = useUser();
  const { addItem } = useCart();
  const toast = useToast();
  const [selectedSize, setSelectedSize] = useState<Record<string, string>>({});
  const [viewProduct, setViewProduct]   = useState<Product | null>(null);
  const [offerProducts, setOfferProducts] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    async function loadProducts() {
      try {
        setIsLoading(true);
        setLoadError(null);

        // Todos los productos activos que tienen una promoción vigente.
        const all = await getAllProducts();
        let offers = all.filter(item => productBadge(item) === 'oferta');
        if (offers.length === 0) {
          // Si no hay ofertas activas, mostramos los destacados para no dejar la sección vacía.
          offers = await getFeaturedProducts(10);
        }

        if (mounted) {
          setOfferProducts(offers.map(mapCatalogProduct));
        }
      } catch (error) {
        if (mounted) {
          setLoadError(error instanceof Error ? error.message : 'No fue posible cargar los productos destacados.');
        }
      } finally {
        if (mounted) setIsLoading(false);
      }
    }

    void loadProducts();

    return () => {
      mounted = false;
    };
  }, []);

  const handleAddToCart = async (product: Product) => {
    const size = selectedSize[product.id] || product.sizes?.[0] || '';
    try {
      const variant =
        product.variants?.find(v => v.is_active && v.presentation === size) ??
        product.variants?.find(v => v.is_active);
      if (!variant) { toast.warning('Sin presentación disponible.'); return; }
      const added = await addItem({
        variantId: variant.id,
        name: product.name,
        category: product.category,
        size: variant.presentation,
        price: variant.discounted_price ?? variant.current_price ?? product.priceValue,
        image: product.images[0],
      });
      if (added) toast.success(`${product.name} añadido al carrito`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No fue posible cargar el producto.');
    }
  };

  const handleToggleSave = (id: string, name: string) => {
    if (!currentUser) {
      toast.info('Inicia sesión para guardar productos');
      onLoginRequired?.();
      return;
    }
    const was = isProductSaved(id);
    toggleSaveProduct(id);
    toast[was ? 'info' : 'success'](was ? `${name} eliminado de guardados` : `${name} guardado`);
  };

  return (
    <section id="productos" className="relative overflow-hidden bg-white pt-8 md:pt-10">
      <div className="px-3 text-center">
        <p className="uppercase text-stone-500" style={{ fontSize: 'clamp(12px, 1.1vw, 16px)', letterSpacing: '0.38em' }}>
          Navidad
        </p>
        <h2 className="mt-3 text-stone-900" style={{ fontSize: 'clamp(30px, min(4.6vw, 8vh), 66px)', lineHeight: 1.15 }}>
          Tu cabello <br className="md:hidden" />
          <em style={{ fontStyle: 'italic', color: SALE_RED }}>lo estaba esperando</em>
        </h2>
      </div>

      {isLoading ? (
        <div className="mx-auto my-10 h-[380px] w-48 animate-pulse rounded-3xl bg-stone-100" />
      ) : offerProducts.length > 0 ? (
        <div className="mt-5">
          <OffersCarousel products={offerProducts} onView={setViewProduct} onAdd={handleAddToCart} />
        </div>
      ) : (
        <p className="px-4 py-12 text-center text-sm text-stone-500">
          {loadError ?? 'Aún no hay productos en oferta.'}
        </p>
      )}

      {/* Página de producto */}
      <AnimatePresence>
        {viewProduct && (
          <ProductPage
            product={viewProduct}
            allProducts={offerProducts}
            selectedSizes={selectedSize}
            onSelectSize={(id, size) => setSelectedSize(s => ({ ...s, [id]: size }))}
            onAddToCart={handleAddToCart}
            onToggleSave={handleToggleSave}
            isSaved={isProductSaved(viewProduct.id)}
            isProductSavedFn={isProductSaved}
            onClose={() => setViewProduct(null)}
            onNavigateTo={p => setViewProduct(p)}
            onLoginRequired={onLoginRequired}
          />
        )}
      </AnimatePresence>
    </section>
  );
}
