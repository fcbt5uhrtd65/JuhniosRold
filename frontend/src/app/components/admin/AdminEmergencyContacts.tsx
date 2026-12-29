import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, FileDown, FileSpreadsheet, MapPin, Phone, Search } from 'lucide-react';
import {
  exportEmergencyContacts,
  getEmergencyContacts,
  type EmergencyContactPage,
  type EmergencyContactRow,
} from '../../services/employees.service';

const hasContact = (row: EmergencyContactRow) =>
  Boolean(row.contact_name && (row.contact_mobile || row.contact_alternate_phone));

const inputCls = 'rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-emerald-600';
const buttonCls = 'inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50';

function PhoneLink({ value }: { value: string }) {
  return (
    <a
      href={`tel:${value.replace(/[^\d+]/g, '')}`}
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-50 px-2.5 py-1 text-sm font-semibold text-emerald-800 hover:bg-emerald-100"
    >
      <Phone size={13} /> {value}
    </a>
  );
}

/** Fila en computador; en celular se apila como tarjeta. */
function ContactRow({ row }: { row: EmergencyContactRow }) {
  return (
    <li className="grid gap-3 border-t border-gray-100 px-4 py-3 md:grid-cols-[2fr_1.2fr_1fr_2fr_1.3fr] md:items-center">
      <div className="min-w-0">
        <p className="text-sm font-bold text-gray-900">{row.full_name}</p>
        <p className="text-xs text-gray-500">
          {row.position || 'Sin cargo'}{row.phone && ` · ${row.phone}`}
        </p>
      </div>
      <div className="text-xs text-gray-600">
        <p>{row.branch || 'Sin sede'}</p>
        <p className="text-gray-400">{row.department || 'Sin área'}</p>
      </div>
      <div className="text-xs text-gray-600">
        <p><b>EPS:</b> {row.eps || '—'}</p>
        <p><b>ARL:</b> {row.arl || '—'}</p>
      </div>
      <div className="min-w-0">
        {row.contact_name && (
          <p className="text-sm font-semibold text-gray-900">
            {row.contact_name}
            {row.contact_relationship && <span className="font-normal text-gray-500"> · {row.contact_relationship}</span>}
          </p>
        )}
        {row.contact_address && (
          <p className="flex items-start gap-1 text-xs text-gray-500">
            <MapPin size={12} className="mt-0.5 shrink-0" /> {row.contact_address}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5 md:flex-col md:items-start">
        {row.contact_mobile && <PhoneLink value={row.contact_mobile} />}
        {row.contact_alternate_phone && <PhoneLink value={row.contact_alternate_phone} />}
        {!hasContact(row) && (
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
            <AlertTriangle size={13} /> Sin contacto
          </span>
        )}
      </div>
    </li>
  );
}

/** Consulta de solo lectura: a quién llamar si un empleado tiene una emergencia. */
export function AdminEmergencyContacts() {
  const [data, setData] = useState<EmergencyContactPage | null>(null);
  const [text, setText] = useState('');
  const [filters, setFilters] = useState({ search: '', branch: '', department: '', missing: false, page: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Cualquier cambio de filtro vuelve a la primera página.
  const change = (next: Partial<typeof filters>) => setFilters(current => ({ ...current, page: 1, ...next }));

  // Espera a que se deje de escribir antes de consultar el servidor.
  useEffect(() => {
    const search = text.trim();
    const timer = setTimeout(() => {
      setFilters(current => (current.search === search ? current : { ...current, search, page: 1 }));
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    let stale = false; // Ignora respuestas de filtros anteriores.
    setLoading(true);
    setError('');
    getEmergencyContacts(filters)
      .then(result => { if (!stale) setData(result); })
      .catch(() => {
        if (stale) return;
        setData(null);
        setError('No se pudieron cargar los contactos de emergencia.');
      })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [filters]);

  const download = (format: 'pdf' | 'xlsx') => {
    setError('');
    exportEmergencyContacts(format, filters).catch((err: Error) => setError(err.message));
  };

  const first = data && data.count ? (data.page - 1) * data.page_size + 1 : 0;
  const last = data ? Math.min(data.page * data.page_size, data.count) : 0;
  const tabCls = (active: boolean) =>
    `rounded-lg px-4 py-2 text-sm font-semibold ${active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Contactos de emergencia</h1>
          <p className="text-sm text-gray-500">A quién llamar si un empleado tiene una emergencia. Solo consulta.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={buttonCls} disabled={!data?.count} onClick={() => download('pdf')}>
            <FileDown size={16} /> PDF
          </button>
          <button type="button" className={buttonCls} disabled={!data?.count} onClick={() => download('xlsx')}>
            <FileSpreadsheet size={16} /> Excel
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-[220px] flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={text}
            onChange={event => setText(event.target.value)}
            placeholder="Buscar por nombre o cargo"
            aria-label="Buscar empleado"
            className={`w-full pl-9 ${inputCls}`}
          />
        </label>
        <select aria-label="Sede" className={inputCls} value={filters.branch} onChange={event => change({ branch: event.target.value })}>
          <option value="">Todas las sedes</option>
          {data?.branches.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <select aria-label="Área" className={inputCls} value={filters.department} onChange={event => change({ department: event.target.value })}>
          <option value="">Todas las áreas</option>
          {data?.departments.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </div>

      <div className="inline-flex gap-1 rounded-xl bg-gray-100 p-1">
        <button type="button" aria-pressed={!filters.missing} className={tabCls(!filters.missing)} onClick={() => change({ missing: false })}>
          Todos ({data?.total ?? 0})
        </button>
        <button type="button" aria-pressed={filters.missing} className={tabCls(filters.missing)} onClick={() => change({ missing: true })}>
          Sin contacto ({data?.missing ?? 0})
        </button>
      </div>

      {error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      <div className={`overflow-hidden rounded-2xl border border-gray-200 bg-white ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
        <div className="hidden gap-3 bg-gray-50 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-gray-500 md:grid md:grid-cols-[2fr_1.2fr_1fr_2fr_1.3fr]">
          <span>Empleado</span><span>Sede / Área</span><span>EPS / ARL</span><span>Contacto de emergencia</span><span>Llamar</span>
        </div>
        <ul>{data?.results.map(row => <ContactRow key={row.id} row={row} />)}</ul>
        {!data?.results.length && !error && (
          <p className="border-t border-gray-100 py-10 text-center text-sm text-gray-500">
            {loading ? 'Cargando contactos...' : 'No hay empleados con estos filtros.'}
          </p>
        )}
      </div>

      {data && data.count > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-500">
          <span>{first}–{last} de {data.count}</span>
          <div className="flex items-center gap-2">
            <button type="button" className={buttonCls} disabled={loading || data.page <= 1} onClick={() => change({ page: data.page - 1 })}>
              <ChevronLeft size={16} /> Anterior
            </button>
            <span>Página {data.page} de {data.pages}</span>
            <button type="button" className={buttonCls} disabled={loading || data.page >= data.pages} onClick={() => change({ page: data.page + 1 })}>
              Siguiente <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
