import { useEffect, useRef, useState } from 'react';
import { motion, useInView } from 'motion/react';
import { ArrowRight, Pause, Play } from 'lucide-react';

const OLIVE = '#2D3A1F';
const SLIDE_MS = 5000;

const slides = [
  { name: 'Citrus', phrase: 'Un toque de sol en tu piel.', image: '/images/splash/citrus.webp' },
  { name: 'Tiempo de Primavera', phrase: 'Florece a tu manera.', image: '/images/splash/tiempo-de-primavera.webp' },
  { name: 'Brisas del Oriente', phrase: 'Deja que el día vaya más despacio.', image: '/images/splash/brisas-del-oriente.webp' },
  { name: 'Luna Clara', phrase: 'Un aroma que acompaña tu luz.', image: '/images/splash/luna-clara.webp' },
  { name: 'Cielo de Noche', phrase: 'Haz de cada noche tu esencia.', image: '/images/splash/cielo-de-noche.webp' },
];

function Poster({ index, className, onClick }: { index: number; className: string; onClick?: () => void }) {
  const slide = slides[index];
  const image = (
    <motion.img
      key={slide.image}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.5 }}
      src={slide.image}
      alt={`Body splash ${slide.name}, Sofi's Secret`}
      loading="lazy"
      draggable={false}
      className="h-full w-full object-cover"
    />
  );
  const base = `block aspect-[9/16] overflow-hidden rounded-2xl bg-stone-100 ${className}`;

  return onClick ? (
    <button type="button" onClick={onClick} aria-label={`Ver ${slide.name}`} className={`${base} transition-transform hover:scale-[1.02]`}>
      {image}
    </button>
  ) : (
    <div className={base}>{image}</div>
  );
}

export function BodySplashShowcase() {
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef, { margin: '-80px' });
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    if (!playing || !inView) return;
    const timer = window.setTimeout(() => setActive((i) => (i + 1) % slides.length), SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [active, playing, inView]);

  const next = (active + 1) % slides.length;
  const afterNext = (active + 2) % slides.length;

  return (
    <section ref={sectionRef} id="splash" className="overflow-hidden bg-white py-20">
      <div className="mx-auto grid max-w-[1400px] items-center gap-10 px-6 md:px-10 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:gap-6 lg:px-14">
        <div className="flex flex-col items-center text-center">
          <span
            className="uppercase text-stone-500"
            style={{ fontWeight: 300, fontSize: 11, letterSpacing: '0.24em' }}
          >
            Lociones corporales
          </span>
          <h2
            className="mt-4"
            style={{
              fontFamily: 'var(--font-display)',
              fontWeight: 500,
              fontSize: 'clamp(40px, 6vw, 60px)',
              letterSpacing: '-0.01em',
              lineHeight: 1.05,
              color: OLIVE,
            }}
          >
            Sofi&apos;s Secret
          </h2>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? 'Pausar carrusel' : 'Reproducir carrusel'}
              className="flex h-10 w-10 items-center sm:h-11 sm:w-11 justify-center rounded-full border border-stone-300 text-stone-700 hover:border-stone-500"
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            {slides.map((slide, i) => (
              <button
                key={slide.name}
                type="button"
                onClick={() => setActive(i)}
                aria-label={`Ver ${slide.name}`}
                aria-current={i === active}
                className="h-10 w-10 sm:h-11 sm:w-11 overflow-hidden rounded-full border-2 p-0.5 transition-colors"
                style={{ borderColor: i === active ? OLIVE : '#e7e5e4' }}
              >
                <img src={slide.image} alt="" loading="lazy" className="h-full w-full rounded-full object-cover" />
              </button>
            ))}
          </div>

          <div className="mt-8 min-h-[112px]">
            <h3
              className="uppercase text-stone-900"
              style={{ fontWeight: 400, fontSize: 17, letterSpacing: '0.3em' }}
            >
              {slides[active].name}
            </h3>
            <p className="mt-3 leading-relaxed text-stone-500" style={{ fontWeight: 300, fontSize: 16 }}>
              {slides[active].phrase}
            </p>
          </div>

          <a
            href="#catalogo"
            className="mt-4 inline-flex items-center gap-2 rounded-full border border-stone-300 px-6 py-3 uppercase text-stone-700 transition-colors hover:border-stone-500 hover:text-stone-900"
            style={{ fontWeight: 400, fontSize: 12, letterSpacing: '0.14em' }}
          >
            Ver catálogo
            <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} />
          </a>
        </div>

        <Poster index={active} className="mx-auto w-full max-w-[360px] lg:h-[640px] lg:w-[360px] xl:h-[720px] xl:w-[405px] xl:max-w-none" />

        <div className="hidden flex-col gap-4 lg:flex">
          <Poster index={next} className="h-[312px] w-[176px] xl:h-[352px] xl:w-[198px]" onClick={() => setActive(next)} />
          <Poster index={afterNext} className="h-[312px] w-[176px] xl:h-[352px] xl:w-[198px]" onClick={() => setActive(afterNext)} />
        </div>
      </div>
    </section>
  );
}
