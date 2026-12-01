export const daysOfWeekFull = [
  { value: '1', label: 'Lunes' },
  { value: '2', label: 'Martes' },
  { value: '3', label: 'Miércoles' },
  { value: '4', label: 'Jueves' },
  { value: '5', label: 'Viernes' },
  { value: '6', label: 'Sábado' },
  { value: '0', label: 'Domingo' },
];

export const formatDateToDDMMYYYY = (dateStringOrDateObject) => {
  let date;
  if (dateStringOrDateObject instanceof Date) {
    date = dateStringOrDateObject;
  } else if (typeof dateStringOrDateObject === 'string') {
    const [year, month, day] = dateStringOrDateObject.split('-').map(Number);
    date = new Date(year, month - 1, day);
  } else if (dateStringOrDateObject && typeof dateStringOrDateObject.toDate === 'function') {
    date = dateStringOrDateObject.toDate();
  } else {
    return '';
  }
  if (isNaN(date.getTime())) return '';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
};

// ─── Tipos de clase: única fuente para nombres y colores ────────────────────
// Para sumar un tipo nuevo alcanza con agregarlo acá (y al tarifario, que
// toma esta misma lista). Los valores guardados son en inglés; también se
// aceptan los nombres en español que quedaron en datos viejos.
// Las clases de cupo compartido (todo menos individual) se agrupan por
// día + hora + tipo: cada alumno es su propio documento.
export const CLASS_TYPES = [
  { value: 'individual', label: 'Individual', short: 'Indiv.',
    badge: 'bg-blue-100 text-blue-800', chip: 'bg-blue-100 text-blue-700 border-blue-300',
    borderPaid: 'border-blue-500', borderUnpaid: 'border-blue-300', bgPaid: 'bg-blue-50', bgUnpaid: 'bg-blue-50/60', text: 'text-blue-900', legend: 'bg-blue-100 border-blue-400' },
  { value: 'group', label: 'Grupal', short: 'Grup.',
    badge: 'bg-amber-100 text-amber-800', chip: 'bg-amber-100 text-amber-700 border-amber-300',
    borderPaid: 'border-amber-500', borderUnpaid: 'border-amber-300', bgPaid: 'bg-amber-50', bgUnpaid: 'bg-amber-50/60', text: 'text-amber-900', legend: 'bg-amber-100 border-amber-500' },
  { value: 'choir', label: 'Coral', short: 'Coral',
    badge: 'bg-pink-100 text-pink-800', chip: 'bg-pink-100 text-pink-700 border-pink-300',
    borderPaid: 'border-pink-500', borderUnpaid: 'border-pink-300', bgPaid: 'bg-pink-50', bgUnpaid: 'bg-pink-50/60', text: 'text-pink-900', legend: 'bg-pink-100 border-pink-400' },
  { value: 'harmony', label: 'Armonía', short: 'Armon.',
    badge: 'bg-violet-100 text-violet-800', chip: 'bg-violet-100 text-violet-700 border-violet-300',
    borderPaid: 'border-violet-500', borderUnpaid: 'border-violet-300', bgPaid: 'bg-violet-50', bgUnpaid: 'bg-violet-50/60', text: 'text-violet-900', legend: 'bg-violet-100 border-violet-400' },
];

const TYPE_ALIASES = { grupal: 'group', coral: 'choir', coro: 'choir', armonia: 'harmony', 'armonía': 'harmony' };

export const normalizeClassType = (type) => {
  const t = String(type || '').toLowerCase().trim();
  if (!t) return 'individual';
  if (CLASS_TYPES.some(c => c.value === t)) return t;
  return TYPE_ALIASES[t] || t;
};

export const getClassTypeInfo = (type) =>
  CLASS_TYPES.find(c => c.value === normalizeClassType(type)) || CLASS_TYPES[0];

// true para las clases de cupo compartido (grupal, coral, armonía).
export const isSharedClassType = (type) => normalizeClassType(type) !== 'individual';

export const mapClassTypeToSpanish = (type) => {
  if (!type) return type;
  const info = CLASS_TYPES.find(c => c.value === normalizeClassType(type));
  return info ? info.label : type;
};
