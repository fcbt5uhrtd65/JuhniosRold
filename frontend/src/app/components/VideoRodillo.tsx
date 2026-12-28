import { useState, useCallback, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Play, Volume2, VolumeX, ChevronLeft, ChevronRight } from 'lucide-react';

import { useCart } from '../contexts/CartContext';
import { useToast } from '../contexts/ToastContext';
import { useUser } from '../contexts/UserContext';
import { getAllProducts, type Product } from '../services/products.service';

const OLIVE = '#2D3A1F';

interface ReelVideo {
  id: number;
  src: string;
  poster: string;
  username: string;
  caption: string;
  /** Producto que aparece en el video. Sin él, no se muestra la tarjeta de compra. */
  product?: { slug: string; presentation?: string; label: string };
}

const REELS: ReelVideo[] = [
  {
    id: 1,
    src: '/videos/reels/menthus-tamanos.mp4',
    poster: '',
    username: 'juhniosrold',
    caption: 'Un tamaño para cada momento con loción térmica Menthus',
    product: { slug: 'locion-termica-de-cannabis-055', presentation: '60 ML', label: 'Loción térmica Menthus' },
  },
  {
    id: 2,
    src: '/videos/reels/menthus-calor-extremo.mp4',
    poster: '',
    username: 'juhniosrold',
    caption: 'Cuidamos tu cabello del calor extremo',
  },
  {
    id: 3,
    src: '/videos/reels/duo-piel-glowing.mp4',
    poster: '',
    username: 'juhniosrold',
    caption: 'El dúo perfecto para una piel glowing e hidratada',
  },
  {
    id: 4,
    src: '/videos/reels/testimonio-menthus.mp4',
    poster: '',
    username: 'juhniosrold',
    caption: 'Testimonio real de la fórmula Menthus',
    product: { slug: 'gel-menthus-verde-1787088479116', presentation: '30 GR', label: 'Crema corporal Menthus' },
  },
  {
    id: 5,
    src: '/videos/reels/proteccion-quimicos.mp4',
    poster: '',
    username: 'juhniosrold',
    caption: 'Protección para el cabello expuesto a químicos',
    product: { slug: 'tratamiento-capilar-romero-086', label: 'Tratamiento capilar Romero' },
  },
  {
    id: 6,
    src: '/videos/reels/altas-temperaturas.mp4',
    poster: '',
    username: 'juhniosrold',
    caption: 'El calor extremo puede fracturar tu cabello',
    product: { slug: 'aceite-capilar-coco-009', label: 'Aceite capilar Coco' },
  },
  {
    id: 7,
    src: '/videos/reels/calidad-juhnios.mp4',
    poster: '',
    username: 'juhniosrold',
    caption: 'Calidad Juhnios para cuidar tu cabello',
    product: { slug: 'shampoo-natural-093', label: 'Shampoo natural Cebolla' },
  },
];

/**
 * Distancia circular más corta entre dos índices en un arreglo de longitud n.
 * Permite que el carrusel "envuelva" (wrap) sin saltos largos.
 */
function circularOffset(index: number, active: number, length: number): number {
  const raw = index - active;
  if (raw > length / 2) return raw - length;
  if (raw < -length / 2) return raw + length;
  return raw;
}

const priceFormat = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0,
});

/** Datos de compra del producto de un video, o null si no está disponible. */
function reelOffer(reel: ReelVideo, products: Product[]) {
  if (!reel.product) return null;
  const product = products.find((item) => item.slug === reel.product?.slug);
  const active = product?.variants.filter((v) => v.is_active) ?? [];
  const variant = active.find((v) => v.presentation === reel.product?.presentation) ?? active[0];
  const price = variant?.discounted_price ?? variant?.current_price;
  if (!product || !variant || price == null) return null;
  return {
    variant,
    price: Number(price),
    name: product.name,
    category: product.category_name,
    label: reel.product.label,
    image: variant.image_url || product.primary_image || product.image_url,
  };
}

/* Medidas de diseño a 1440 px de ancho: tarjeta central, vecinas y extremos. */
const CARDS = [
  { width: 384, height: 660, x: 0 },
  { width: 292, height: 540, x: 358 },
  { width: 240, height: 440, x: 644 },
];

function useCardScale() {
  const measure = () => {
    const width = window.innerWidth;
    if (width < 768) return (width * 0.74) / CARDS[0].width;
    // En computador la sección completa (título, videos y flechas) debe caber en la pantalla.
    const fitHeight = (window.innerHeight - 250) / CARDS[0].height;
    return Math.max(0.55, Math.min(0.82, width / 1440, fitHeight));
  };
  const [scale, setScale] = useState(measure);
  useEffect(() => {
    const onResize = () => setScale(measure());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return scale;
}

export function VideoRodillo({ onLoginRequired }: { onLoginRequired?: () => void } = {}) {
  const { currentUser } = useUser();
  const { addItem } = useCart();
  const toast = useToast();
  const scale = useCardScale();
  const [products, setProducts] = useState<Product[]>([]);
  const [adding, setAdding] = useState(false);
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const touchStartX = useRef<number | null>(null);

  const goTo = useCallback((index: number) => {
    setActive(((index % REELS.length) + REELS.length) % REELS.length);
    setPlaying(true);
  }, []);

  const togglePlaying = useCallback(() => {
    const video = activeVideoRef.current;

    if (playing) {
      video?.pause();
      setPlaying(false);
      return;
    }

    video?.play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  }, [playing]);

  useEffect(() => {
    let mounted = true;
    getAllProducts()
      .then((all) => { if (mounted) setProducts(all); })
      .catch(() => { /* sin productos, los videos se ven sin tarjeta de compra */ });
    return () => { mounted = false; };
  }, []);

  const handleAdd = async (offer: NonNullable<ReturnType<typeof reelOffer>>) => {
    if (!currentUser) {
      toast.info('Inicia sesión para añadir productos al carrito');
      onLoginRequired?.();
      return;
    }
    setAdding(true);
    const added = await addItem({
      variantId: offer.variant.id,
      name: offer.name,
      category: offer.category,
      size: offer.variant.presentation,
      price: offer.price,
      image: offer.image,
    });
    setAdding(false);
    if (added) toast.success(`${offer.label} añadido al carrito`);
  };

  const handleTouchStart = (event: React.TouchEvent) => {
    touchStartX.current = event.touches[0].clientX;
  };

  const handleTouchEnd = (event: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const delta = event.changedTouches[0].clientX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) < 40) return;
    goTo(active + (delta < 0 ? 1 : -1));
  };

  useEffect(() => {
    const video = activeVideoRef.current;
    if (!video) return;

    video.muted = muted;

    if (!playing) {
      video.pause();
      return;
    }

    video.play().catch(() => {
      setPlaying(false);
    });
  }, [active, muted, playing]);

  const offer = reelOffer(REELS[active], products);
  const arrowClass =
    'flex h-11 w-11 items-center justify-center rounded-full border border-stone-300 bg-white text-stone-800 transition-colors hover:border-stone-500';

  return (
    <section className="overflow-hidden py-8 sm:py-10" style={{ backgroundColor: '#F9F8F4' }}>
      <h2
        className="mb-6 px-6 text-center text-stone-900"
        style={{ fontFamily: 'var(--font-display)', fontWeight: 500, fontSize: 'clamp(30px, 3vw, 42px)', lineHeight: 1.2 }}
      >
        Rituales que <span style={{ color: OLIVE }}>transforman</span>
      </h2>

      {/* Rodillo de reels */}
      <div
        className="relative w-full select-none"
        style={{ height: CARDS[0].height * scale, touchAction: 'pan-y' }}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {REELS.map((reel, index) => {
          const offset = circularOffset(index, active, REELS.length);
          const distance = Math.abs(offset);
          if (distance > 2) return null;

          const isActive = offset === 0;
          const card = CARDS[distance];
          const width = card.width * scale;
          const height = card.height * scale;

          return (
            <motion.div
              key={reel.id}
              className="absolute left-1/2 top-1/2 overflow-hidden rounded-[20px] bg-stone-200 shadow-xl"
              style={{ zIndex: 10 - distance, cursor: isActive ? 'default' : 'pointer' }}
              initial={false}
              animate={{
                width,
                height,
                x: Math.sign(offset) * card.x * scale - width / 2,
                y: -height / 2,
              }}
              transition={{ type: 'spring', stiffness: 260, damping: 30 }}
              onClick={() => !isActive && goTo(index)}
            >
              <video
                ref={isActive ? activeVideoRef : undefined}
                key={`${reel.id}-${isActive ? 'active' : 'preview'}`}
                src={reel.src}
                poster={reel.poster || undefined}
                className="absolute inset-0 h-full w-full object-cover"
                autoPlay={isActive && playing}
                loop
                playsInline
                muted={!isActive || muted}
                controls={false}
                preload={isActive ? 'auto' : 'metadata'}
                aria-label={reel.caption}
              />
              <div
                className={`absolute inset-0 bg-gradient-to-t ${
                  isActive ? 'from-black/50 via-transparent to-black/20' : 'from-black/60 via-black/20 to-black/20'
                }`}
              />

              {isActive && (
                <>
                  <button
                    onClick={(event) => { event.stopPropagation(); togglePlaying(); }}
                    aria-label={playing ? 'Pausar' : 'Reproducir'}
                    className="absolute inset-0 flex items-center justify-center"
                  >
                    <AnimatePresence>
                      {!playing && (
                        <motion.div
                          initial={{ opacity: 0, scale: 0.7 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.7 }}
                          transition={{ duration: 0.15 }}
                          className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90"
                        >
                          <Play className="ml-0.5 h-5 w-5" style={{ color: OLIVE }} fill={OLIVE} />
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </button>

                  <span className="pointer-events-none absolute left-5 top-5 text-[15px] text-white">
                    {reel.username}
                  </span>
                  <button
                    onClick={(event) => { event.stopPropagation(); setMuted((current) => !current); }}
                    aria-label={muted ? 'Activar sonido' : 'Silenciar'}
                    className="absolute right-2 top-3 flex h-10 w-10 items-center justify-center rounded-full bg-black/40 text-white"
                  >
                    {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                  </button>

                  {offer && (
                    <div className="absolute bottom-3 left-3 right-3 flex items-center gap-2.5 rounded-2xl bg-white p-2.5">
                      <img src={offer.image} alt="" className="h-14 w-10 flex-shrink-0 rounded-md object-cover" />
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[13px] leading-tight text-stone-900 sm:text-sm">{offer.label}</p>
                        <p className="mt-0.5 text-[13px] text-stone-500">
                          {priceFormat.format(offer.price)} · {offer.variant.presentation}
                        </p>
                      </div>
                      <button
                        onClick={(event) => { event.stopPropagation(); void handleAdd(offer); }}
                        disabled={adding}
                        className="flex-shrink-0 rounded-full px-4 py-2.5 text-[13px] text-white disabled:opacity-60 sm:px-5"
                        style={{ backgroundColor: OLIVE }}
                      >
                        Añadir
                      </button>
                    </div>
                  )}
                </>
              )}
            </motion.div>
          );
        })}
      </div>

      {/* Controles */}
      <div className="mt-5 flex items-center justify-center gap-3 px-4 sm:gap-4">
        <button onClick={() => goTo(active - 1)} aria-label="Reel anterior" className={arrowClass}>
          <ChevronLeft className="h-4 w-4" strokeWidth={2} />
        </button>
        <div className="flex items-center gap-2 sm:gap-3.5">
          {REELS.map((reel, index) => (
            <button
              key={reel.id}
              onClick={() => goTo(index)}
              aria-label={`Ir al video ${index + 1}`}
              className="h-[7px] rounded-full transition-all"
              style={{
                width: index === active ? 26 : 7,
                backgroundColor: index === active ? OLIVE : '#D3D1CB',
              }}
            />
          ))}
        </div>
        <button onClick={() => goTo(active + 1)} aria-label="Siguiente video" className={arrowClass}>
          <ChevronRight className="h-4 w-4" strokeWidth={2} />
        </button>
      </div>
    </section>
  );
}
