/* Fondo suave de cada tarjeta según el producto. Las fotos tienen fondo blanco:
   con mix-blend-multiply el blanco toma este color sin editar la imagen. */
const CARD_TINTS: Array<[RegExp, string]> = [
  [/beb[eé]|baby azul|azul/i, '#E8F4FC'],
  [/rosad|romero|quina|keratina|woman/i, '#FCEDF0'],
  [/menthus|mentol|cannabis|verde|aguacate|s[aá]bila/i, '#EEF6EA'],
  [/coco|argan|arg[aá]n|casta|chocolate|beige|cobrizo/i, '#F8F1E9'],
  [/cebolla|violeta|magenta|borgo|amino/i, '#F7ECF4'],
];

export function getCardTint(name: string): string {
  return CARD_TINTS.find(([pattern]) => pattern.test(name))?.[1] ?? '#F3F1EC';
}

/* Los nombres vienen en mayúsculas desde el panel; aquí solo cambia cómo se ven. */
const CAPITALIZED_WORDS = new Set([
  'cebolla', 'romero', 'quina', 'coco', 'argán', 'argan', 'keratina', 'menthus', 'cannabis',
  'árnica', 'arnica', 'aguacate', 'ajo', 'lino', 'baby', 'fantasy', 'magic', 'citrus', 'e',
]);

export function getPrettyName(name: string): string {
  return name
    .toLocaleLowerCase('es')
    .replace(/\bbebe\b/g, 'bebé')
    .split(/\s+/)
    .map((word, i) => (i === 0 || CAPITALIZED_WORDS.has(word) ? word.charAt(0).toLocaleUpperCase('es') + word.slice(1) : word))
    .join(' ');
}

export function getPrettySize(size: string): string {
  return size.replace(/\bGR\b/g, 'g').replace(/\bML\b/g, 'ml').replace(/\bUND\b/g, 'und');
}
