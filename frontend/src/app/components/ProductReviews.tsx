import { useEffect, useState } from 'react';
import { motion } from 'motion/react';

import { getAllProducts, type Product } from '../services/products.service';
import { getRecentReviews, type ProductReview } from '../services/reviews.service';
import { getCardTint, getPrettyName } from '../utils/productDisplay';

const OLIVE = '#2D3A1F';

/* Productos que se muestran mientras no haya opiniones de clientes. Los textos
   son descripción de la marca: no se presentan como opinión de nadie. */
const FEATURED = [
  {
    slug: 'acondicionador-capilar-cebolla-089',
    text: 'Con keratina y extracto de cebolla, sin sulfatos ni parabenos. En sobres para llevar tu rutina a donde vayas.',
  },
  {
    slug: 'acondicionador-capilar-romero-090',
    text: 'Romero, quina y keratina en un acondicionador sin sulfatos ni parabenos, con un aroma que se queda contigo.',
  },
  {
    slug: 'crema-para-peinar-095',
    text: 'Crema para peinar de cebolla con aminoácidos y acondicionadores, para el último paso de tu rutina.',
  },
];

interface Card {
  key: string;
  product: Product;
  text: string;
  review?: ProductReview;
}

function openProduct(slug: string) {
  window.history.pushState({}, '', `/?producto=${slug}#catalogo`);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function ProductReviews() {
  const [products, setProducts] = useState<Product[]>([]);
  const [reviews, setReviews] = useState<ProductReview[]>([]);

  useEffect(() => {
    let mounted = true;
    getAllProducts()
      .then((all) => { if (mounted) setProducts(all); })
      .catch(() => undefined);
    getRecentReviews()
      .then((all) => { if (mounted) setReviews(all); })
      .catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  // Opiniones reales con comentario, de productos que siguen a la venta.
  const reviewCards: Card[] = reviews.flatMap((review) => {
    const product = products.find((item) => item.id === review.product);
    return product && review.comment.trim()
      ? [{ key: review.id, product, text: review.comment, review }]
      : [];
  }).slice(0, 3);

  const hasReviews = reviewCards.length > 0;
  const cards: Card[] = hasReviews
    ? reviewCards
    : FEATURED.flatMap(({ slug, text }) => {
        const product = products.find((item) => item.slug === slug);
        return product ? [{ key: slug, product, text }] : [];
      });

  if (cards.length === 0) return null;

  const average = reviews.reduce((sum, item) => sum + item.rating, 0) / (reviews.length || 1);

  return (
    <section id="resenas" className="px-4 py-16 md:px-8 md:py-20" style={{ backgroundColor: '#F6F5F1' }}>
      <div className="mx-auto max-w-[1300px]">
        <h2
          className="text-center leading-tight"
          style={{ fontSize: 'clamp(32px, 4.4vw, 60px)', color: OLIVE }}
        >
          {hasReviews ? 'Lo que dicen nuestros clientes' : 'Favoritos de la casa'}
        </h2>
        <p
          className="mt-4 text-center uppercase text-stone-500"
          style={{ fontWeight: 300, fontSize: 'clamp(11px, 1.2vw, 15px)', letterSpacing: '0.24em' }}
        >
          {hasReviews
            ? `★ ${average.toFixed(1)} de 5, según ${reviews.length} ${reviews.length === 1 ? 'opinión' : 'opiniones'}`
            : '¿Ya los probaste? Cuéntanos qué tal te fue'}
        </p>

        <div className="mt-10 grid gap-6 md:grid-cols-3">
          {cards.map(({ key, product, text, review }, index) => (
            <motion.article
              key={key}
              initial={{ opacity: 0, y: 18 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ delay: index * 0.08, duration: 0.45 }}
              className="flex flex-col overflow-hidden rounded-3xl bg-white"
            >
              <div className="h-[260px] p-7 md:h-[310px]" style={{ backgroundColor: getCardTint(product.name) }}>
                <img
                  src={product.primary_image || product.image_url}
                  alt={product.name}
                  loading="lazy"
                  className="h-full w-full object-contain mix-blend-multiply brightness-105"
                />
              </div>

              <div className="flex flex-1 flex-col p-6 md:p-8">
                {review && (
                  <p className="mb-4 text-xl tracking-[0.2em]" aria-label={`${review.rating} de 5 estrellas`}>
                    <span className="text-amber-400">{'★'.repeat(review.rating)}</span>
                    <span className="text-stone-200">{'★'.repeat(5 - review.rating)}</span>
                  </p>
                )}
                <p className="text-[18px] leading-relaxed text-stone-700 md:text-[20px]" style={{ fontWeight: 300 }}>
                  {review ? `“${text}”` : text}
                </p>

                <div className="mt-auto pt-8">
                  {review && (
                    <p className="uppercase text-stone-900" style={{ fontSize: 13, letterSpacing: '0.14em' }}>
                      {review.userName}
                    </p>
                  )}
                  <p className="mt-1 text-[14px] text-stone-500">{getPrettyName(product.name)}</p>
                  <button
                    type="button"
                    onClick={() => openProduct(product.slug)}
                    className="mt-5 w-full rounded-full px-6 py-4 uppercase text-white transition-opacity hover:opacity-85"
                    style={{ backgroundColor: OLIVE, fontSize: 13, letterSpacing: '0.14em' }}
                  >
                    Comprar producto
                  </button>
                </div>
              </div>
            </motion.article>
          ))}
        </div>
      </div>
    </section>
  );
}
