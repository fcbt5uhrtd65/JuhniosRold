// ============================================================
// AdminContext — Juhnios Rold Frontend
// Admin auth + data management with real API + localStorage fallback
// ============================================================

import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import type { User, Product, Inventory, Order, Payment, Customer } from '../types/admin';
import {
  loginUser,
  getCurrentUser,
  logoutUser,
} from '../services/auth.service';
import {
  getAllProductsForAdmin,
  createProduct as apiCreateProduct,
  updateProduct as apiUpdateProduct,
  deleteProduct as apiDeleteProduct,
  type Product as ApiProduct,
} from '../services/products.service';
import {
  createInitialStock,
  findStockByVariant,
  getInventoryStock,
  setInventoryQuantity,
  updateStockMinimum,
  type InventoryStock,
} from '../services/inventory.service';
import {
  getOrders,
  updateOrderStatus as apiUpdateOrderStatus,
} from '../services/orders.service';
import {
  createCustomer as apiCreateCustomer,
  deleteCustomer as apiDeleteCustomer,
  getCustomers,
  updateCustomer as apiUpdateCustomer,
  type BackendCustomer,
} from '../services/customers.service';
import {
  ApiError,
  getAccessToken,
  clearTokens,
  onAuthSessionInvalidated,
  isBackendAvailable,
} from '../services/api';

interface AdminContextType {
  currentUser: User | null;
  products: Product[];
  inventory: Inventory[];
  orders: Order[];
  payments: Payment[];
  customers: Customer[];
  isLoading: boolean;
  backendOnline: boolean;
  login: (email: string, password: string) => boolean | Promise<boolean | { ok: false; message: string }>;
  logout: () => void;
  addProduct: (product: Omit<Product, 'id'>) => void | Promise<void>;
  updateProduct: (id: string, product: Partial<Product>) => void | Promise<void>;
  deleteProduct: (id: string) => void | Promise<void>;
  updateInventory: (productId: string, stock: number) => void | Promise<void>;
  updateOrderStatus: (orderId: string, status: Order['estado']) => void | Promise<void>;
  addCustomer: (customer: Omit<Customer, 'id' | 'totalCompras'>) => void | Promise<void>;
  updateCustomer: (id: string, customer: Partial<Customer>) => void | Promise<void>;
  deleteCustomer: (id: string) => void | Promise<void>;
  refreshData: () => Promise<void>;
}

const AdminContext = createContext<AdminContextType | undefined>(undefined);

const STORAGE_KEYS = {
  USER: 'admin_user',
  PRODUCTS: 'admin_products',
  INVENTORY: 'admin_inventory',
  ORDERS: 'admin_orders',
  PAYMENTS: 'admin_payments',
  CUSTOMERS: 'admin_customers',
};

function isQuotaExceededError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' || error.code === 22)
  );
}

// El cache en localStorage es solo un respaldo para modo offline: si falla
// (p.ej. QuotaExceededError, que algunos perfiles de navegador disparan con
// cuotas muy reducidas incluso con pocos KB en uso), no debe interrumpir el
// uso de los datos ya obtenidos de la API. Si se llena la cuota, se libera
// espacio limpiando el propio cache del admin antes de reintentar una vez.
function safeSetItem(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      console.warn(`No se pudo guardar "${key}" en localStorage:`, error);
    }
    try {
      Object.values(STORAGE_KEYS).forEach(storageKey => {
        if (storageKey !== key) localStorage.removeItem(storageKey);
      });
      localStorage.setItem(key, value);
    } catch {
      // Persiste el fallo silenciosamente: los datos en memoria siguen siendo válidos.
    }
  }
}

const DEMO_ADMIN_PASSWORD = 'Admin123!';

const INTERNAL_ROLES = new Set<User['rol']>([
  'ADMIN',
  'SELLER',
  'DISTRIBUTOR',
  'RRHH',
  'EMPLEADO',
  'PEDIDOS',
  'SEGURIDAD_SALUD',
  'PLANEACION',
  'DISPENSADOR',
  'VERIFICADOR_DISPENSACION',
  'OPERARIO_PRODUCCION',
  'SUPERVISOR_PRODUCCION',
  'OPERARIO_LLENADO',
  'OPERARIO_ACONDICIONAMIENTO',
  'ASEGURAMIENTO_CALIDAD',
  'CONTROL_CALIDAD',
  'DIRECTOR_TECNICO',
  'AUDITOR',
  'CONTABILIDAD',
  'TESORERIA',
]);

// Offline demo users mirror the accounts created by seed_admin_users.
const MOCK_USERS: User[] = [
  { id: '1', nombre: 'Admin Principal', email: 'admin@juhnios.com', rol: 'ADMIN' },
  { id: '2', nombre: 'Recursos Humanos', email: 'rrhh@juhnios.com', rol: 'RRHH' },
  { id: '3', nombre: 'Pedidos', email: 'pedidos@juhnios.com', rol: 'PEDIDOS' },
  { id: '4', nombre: 'Empleado Demo', email: 'empleado@juhnios.com', rol: 'EMPLEADO' },
];

const INITIAL_PRODUCTS: Product[] = [
  {
    id: '1',
    nombre: 'Aceite de Romero',
    categoria: 'capilar',
    tipo: 'Aceite',
    presentacion: '120ml',
    precio: 28900,
    descripcion: 'Estimula el crecimiento capilar',
    imagen: 'https://images.unsplash.com/photo-1571875257727-256c39da42af?w=600&q=80',
    estado: 'activo',
  },
  {
    id: '2',
    nombre: 'Silicona de Lino',
    categoria: 'capilar',
    tipo: 'Silicona',
    presentacion: '50ml',
    precio: 24900,
    descripcion: 'Brillo y suavidad',
    imagen: 'https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b?w=600&q=80',
    estado: 'activo',
  },
  {
    id: '3',
    nombre: 'Tratamiento Keratina',
    categoria: 'capilar',
    tipo: 'Tratamiento',
    presentacion: '220gr',
    precio: 38900,
    descripcion: 'Reconstrucción profunda',
    imagen: 'https://images.unsplash.com/photo-1519415510236-718bdfcd89c8?w=600&q=80',
    estado: 'activo',
  },
];

const INITIAL_INVENTORY: Inventory[] = [
  { id: '1', productoId: '1', stockActual: 8, stockMinimo: 10, ubicacion: 'Bodega Principal' },
  { id: '2', productoId: '2', stockActual: 25, stockMinimo: 15, ubicacion: 'Bodega Principal' },
  { id: '3', productoId: '3', stockActual: 3, stockMinimo: 5, ubicacion: 'Tienda' },
];

const INITIAL_CUSTOMERS: Customer[] = [
  {
    id: '1',
    tipoDocumento: 'CC',
    documento: '1000000001',
    nombre: 'María González',
    telefono: '3001234567',
    email: 'maria@email.com',
    direccion: 'Calle 123 #45-67',
    ciudad: 'Bogotá',
    totalCompras: 145600,
    ultimaCompra: new Date().toISOString(),
  },
  {
    id: '2',
    tipoDocumento: 'CC',
    documento: '1000000002',
    nombre: 'Andrea Ramírez',
    telefono: '3009876543',
    email: 'andrea@email.com',
    direccion: 'Carrera 50 #12-34',
    ciudad: 'Medellín',
    totalCompras: 89500,
    ultimaCompra: new Date(Date.now() - 86400000 * 2).toISOString(),
  },
];

const INITIAL_ORDERS: Order[] = [
  {
    id: '1',
    clienteId: '1',
    productos: [
      { productoId: '1', nombre: 'Aceite de Romero', cantidad: 2, precio: 28900 },
      { productoId: '2', nombre: 'Silicona de Lino', cantidad: 1, precio: 24900 },
    ],
    total: 82700,
    estado: 'enviado',
    fecha: new Date().toISOString(),
    metodoPago: 'nequi',
  },
  {
    id: '2',
    clienteId: '2',
    productos: [
      { productoId: '3', nombre: 'Tratamiento Keratina', cantidad: 1, precio: 38900 },
    ],
    total: 38900,
    estado: 'pendiente',
    fecha: new Date(Date.now() - 3600000).toISOString(),
  },
];

const INITIAL_PAYMENTS: Payment[] = [
  {
    id: '1',
    pedidoId: '1',
    metodo: 'nequi',
    estado: 'aprobado',
    referencia: 'NEQ123456789',
    monto: 82700,
    fecha: new Date().toISOString(),
  },
];

// ---- Map API product → admin Product ----
function mapApiProduct(p: ApiProduct): Product {
  const variants = p.variants ?? [];
  const primaryVariant = variants.find(variant => variant.is_active) ?? variants[0];
  const otrasPresentaciones = variants
    .filter(variant => variant.id !== primaryVariant?.id && variant.presentation)
    .map(variant => variant.presentation);
  const presentaciones = variants
    .filter(variant => variant.presentation)
    .map(variant => {
      const primaryImage = [...(variant.images ?? [])].sort((a, b) =>
        a.is_primary === b.is_primary ? a.position - b.position : a.is_primary ? -1 : 1,
      )[0];
      return {
        id: variant.id,
        nombre: variant.presentation,
        sku: variant.sku || undefined,
        precio: variant.current_price ?? null,
        precioOferta: variant.discounted_price ?? null,
        costo: variant.cost ?? undefined,
        imagen: primaryImage?.image || variant.image_url || undefined,
        activa: variant.is_active,
      };
    });
  // La presentación principal va primero, para que la card arranque igual que antes.
  presentaciones.sort((a, b) => (a.id === primaryVariant?.id ? -1 : b.id === primaryVariant?.id ? 1 : 0));
  const attrs = primaryVariant?.attributes ?? {};
  const productType = attrs.type;
  const marca = attrs.brand ?? attrs.marca;
  const codigo = attrs.sku ?? primaryVariant?.sku;
  const beneficios = attrs.benefits ?? attrs.beneficios;
  const modoDeUso = attrs.how_to_use ?? attrs.modoDeUso;
  const ingredientes = attrs.ingredients ?? attrs.ingredientes;

  return {
    id: p.id,
    nombre: p.name,
    categoria: p.category_slug || p.category,
    tipo: typeof productType === 'string' ? productType : p.category_name,
    presentacion: primaryVariant?.presentation ?? p.sizes[0] ?? '',
    presentacionNumero: primaryVariant?.presentation_number ?? undefined,
    presentacionUnidad: primaryVariant?.presentation_unit || undefined,
    otrasPresentaciones: otrasPresentaciones.length > 0 ? otrasPresentaciones : undefined,
    presentaciones: presentaciones.length > 0 ? presentaciones : undefined,
    precio: p.price ?? 0,
    precioCosto: primaryVariant?.cost ?? undefined,
    descripcion: p.description,
    imagen: p.primary_image ?? '',
    imagenes: p.image_urls,
    calificacionPromedio: p.rating_average,
    cantidadReseñas: p.rating_count,
    estado: p.is_active ? 'activo' : 'inactivo',
    codigo: typeof codigo === 'string' ? codigo : undefined,
    marca: typeof marca === 'string' ? marca : undefined,
    beneficios: typeof beneficios === 'string' ? beneficios : undefined,
    modoDeUso: typeof modoDeUso === 'string' ? modoDeUso : undefined,
    ingredientes: typeof ingredientes === 'string' ? ingredientes : undefined,
    controlarInventario: true,
    fechaCreacion: p.created_at,
  };
}

// ---- Map API order → admin Order ----
function mapApiOrder(o: {
  id: string; order_number?: string; status: string; total_amount: number; created_at: string;
  payment_method?: string; user_id?: string; items?: Array<{
    product_id: string; product_name: string; quantity: number; unit_price: number;
  }>;
  shipping_address?: {
    address_line1?: string; city?: string; department?: string; country?: string;
    latitude?: number | null; longitude?: number | null;
  };
}): Order {
  const statusMap: Record<string, Order['estado']> = {
    pending: 'pendiente',
    confirmed: 'confirmado',
    processing: 'procesando',
    packed: 'empacado',
    paid: 'pagado',
    shipped: 'enviado',
    in_transit: 'en_camino',
    delivered: 'entregado',
    cancelled: 'cancelado',
    returned: 'devuelto',
    failed: 'fallido',
  };
  return {
    id: o.id,
    numero: o.order_number,
    clienteId: o.user_id ?? '',
    productos: (o.items ?? []).map(i => ({
      productoId: i.product_id,
      nombre: i.product_name,
      cantidad: i.quantity,
      precio: i.unit_price,
    })),
    total: o.total_amount,
    estado: statusMap[o.status] ?? 'pendiente',
    fecha: o.created_at,
    metodoPago: o.payment_method,
    direccionEnvio: o.shipping_address?.address_line1,
    ciudadEnvio: o.shipping_address?.city,
    departamentoEnvio: o.shipping_address?.department,
    paisEnvio: o.shipping_address?.country,
    latitudEnvio: o.shipping_address?.latitude ?? null,
    longitudEnvio: o.shipping_address?.longitude ?? null,
  };
}

function mapApiCustomer(customer: BackendCustomer): Customer {
  return {
    id: customer.id,
    tipoDocumento: customer.document_type,
    documento: customer.document_number,
    nombre: `${customer.first_name} ${customer.last_name}`.trim(),
    telefono: customer.phone,
    email: customer.email,
    direccion: customer.address,
    ciudad: customer.city,
    totalCompras: customer.total_compras ?? 0,
    ultimaCompra: customer.ultima_compra ?? customer.updated_at ?? customer.created_at,
    modoCompra: customer.purchase_mode ?? 'RETAIL',
    codigoMayorista: customer.wholesale_code,
    companyName: customer.company_name || undefined,
    companyIdType: customer.company_id_type || undefined,
    companyIdTypeOther: customer.company_id_type_other || undefined,
    companyIdNumber: customer.company_id_number || undefined,
    businessType: customer.business_type || undefined,
    isInternationalDistributor: customer.is_international_distributor,
    companyPhone: customer.company_phone || undefined,
  };
}

function splitCustomerName(name: string) {
  const nameParts = name.trim().split(/\s+/).filter(Boolean);
  return {
    first_name: nameParts[0] ?? name.trim(),
    last_name: nameParts.slice(1).join(' '),
  };
}

function mapApiInventory(stocks: InventoryStock[], apiProducts: ApiProduct[]): Inventory[] {
  const variantById = new Map(
    apiProducts.flatMap(product =>
      product.variants.map(variant => [variant.id, { productId: product.id, variant }] as const),
    ),
  );

  return stocks.flatMap(stock => {
    const match = variantById.get(stock.variantId);
    if (!match) {
      return [];
    }

    return [{
      id: stock.id,
      productoId: match.productId,
      varianteId: stock.variantId,
      ubicacionId: stock.locationId,
      stockActual: stock.quantity,
      stockMinimo: stock.minimumQuantity,
      ubicacion: [stock.warehouseName, stock.locationName].filter(Boolean).join(' / '),
      presentacionVariante: match.variant.presentation,
      codigoVariante: match.variant.sku,
    }];
  });
}

function mapAdminUser(user: Awaited<ReturnType<typeof getCurrentUser>>): User {
  return {
    id: user.id,
    nombre: `${user.first_name} ${user.last_name}`.trim() || user.email,
    email: user.email,
    rol: user.role,
    canViewLoans: user.can_view_loans,
    canManageLoans: user.can_manage_loans,
    allRoleCodes: user.all_role_codes,
  };
}

export function AdminProvider({ children }: { children: ReactNode }) {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [inventory, setInventory] = useState<Inventory[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [backendOnline, setBackendOnline] = useState(false);
  const refreshSeq = useRef(0);

  const resetAdminSession = useCallback(() => {
    setCurrentUser(null);
    setProducts([]);
    setInventory([]);
    setOrders([]);
    setPayments([]);
    setCustomers([]);
    setBackendOnline(false);
    setIsLoading(false);
  }, []);

  // Restore data and validate an administrative session on mount.
  useEffect(() => {
    const savedProducts = localStorage.getItem(STORAGE_KEYS.PRODUCTS);
    setProducts(savedProducts ? JSON.parse(savedProducts) : INITIAL_PRODUCTS);

    const savedInventory = localStorage.getItem(STORAGE_KEYS.INVENTORY);
    setInventory(savedInventory ? JSON.parse(savedInventory) : INITIAL_INVENTORY);

    const savedOrders = localStorage.getItem(STORAGE_KEYS.ORDERS);
    setOrders(savedOrders ? JSON.parse(savedOrders) : INITIAL_ORDERS);

    const savedPayments = localStorage.getItem(STORAGE_KEYS.PAYMENTS);
    setPayments(savedPayments ? JSON.parse(savedPayments) : INITIAL_PAYMENTS);

    const savedCustomers = localStorage.getItem(STORAGE_KEYS.CUSTOMERS);
    setCustomers(savedCustomers ? JSON.parse(savedCustomers) : INITIAL_CUSTOMERS);

    async function restoreSession() {
      const online = await isBackendAvailable().catch(() => false);
      setBackendOnline(online);

      if (online && getAccessToken()) {
        try {
          const user = await getCurrentUser();
          if (INTERNAL_ROLES.has(user.role)) {
            const adminUser = mapAdminUser(user);
            setCurrentUser(adminUser);
            localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(adminUser));
          } else {
            setCurrentUser(null);
            localStorage.removeItem(STORAGE_KEYS.USER);
          }
        } catch {
          setCurrentUser(null);
          localStorage.removeItem(STORAGE_KEYS.USER);
        }
      } else if (!online) {
        const savedUser = localStorage.getItem(STORAGE_KEYS.USER);
        if (savedUser) {
          try {
            const parsed = JSON.parse(savedUser) as User;
            if (MOCK_USERS.some(user => user.email === parsed.email)) {
              setCurrentUser(parsed);
            }
          } catch {
            localStorage.removeItem(STORAGE_KEYS.USER);
          }
        }
      }

      setIsLoading(false);
    }

    void restoreSession();
  }, []);

  useEffect(() => {
    return onAuthSessionInvalidated(() => {
      resetAdminSession();
      localStorage.removeItem(STORAGE_KEYS.USER);
    });
  }, [resetAdminSession]);

  // Persist changes
  useEffect(() => { if (products.length > 0) safeSetItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(products)); }, [products]);
  useEffect(() => { if (inventory.length > 0) safeSetItem(STORAGE_KEYS.INVENTORY, JSON.stringify(inventory)); }, [inventory]);
  useEffect(() => { if (orders.length > 0) safeSetItem(STORAGE_KEYS.ORDERS, JSON.stringify(orders)); }, [orders]);
  useEffect(() => { if (payments.length > 0) safeSetItem(STORAGE_KEYS.PAYMENTS, JSON.stringify(payments)); }, [payments]);
  useEffect(() => { if (customers.length > 0) safeSetItem(STORAGE_KEYS.CUSTOMERS, JSON.stringify(customers)); }, [customers]);

  // ---- Fetch data from API (when online and admin) ----
  // Guarda de concurrencia: si se disparan varios refreshData() solapados
  // (p.ej. uno automático + uno manual tras crear un producto), solo la
  // llamada más reciente puede escribir el estado. Sin esto, una respuesta
  // vieja que llega tarde podía sobreescribir datos más nuevos y causar que
  // un producto recién creado "parpadeara" (apareciera y desapareciera).
  const refreshData = useCallback(async () => {
    const mySeq = ++refreshSeq.current;
    const isStale = () => refreshSeq.current !== mySeq;

    let online = false;
    try {
      online = await isBackendAvailable();
    } catch {
      online = false;
    }
    if (isStale()) return;
    setBackendOnline(online);
    if (!online || !getAccessToken()) return;

    setIsLoading(true);
    try {
      const role = currentUser?.rol;
      const canViewProducts = role === 'ADMIN' || role === 'SELLER';
      const canViewInventory = role === 'ADMIN' || role === 'SELLER';
      const canViewOrders = role === 'ADMIN' || role === 'SELLER' || role === 'DISTRIBUTOR' || role === 'PEDIDOS';
      const canViewCustomers = role === 'ADMIN' || role === 'SELLER' || role === 'PEDIDOS';

      if (canViewProducts) {
        try {
          const apiProducts = await getAllProductsForAdmin();
          // Las materias primas tienen su propio módulo; su producto puente
          // (categoría "materias-primas") no debe aparecer en Productos.
          const mappedProducts = apiProducts
            .filter(product => (
              product.category_slug !== 'materias-primas'
              && !product.variants.some(variant => variant.attributes?.inventory_item_type === 'raw_material')
            ))
            .map(mapApiProduct);
          if (isStale()) return;
          setProducts(mappedProducts);
          safeSetItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(mappedProducts));
        } catch (error) {
          console.error('No se pudieron cargar los productos:', error);
          if (!isStale()) setProducts([]);
        }
      } else if (!isStale()) {
        setProducts([]);
      }

      if (canViewInventory) {
        try {
          const [stock, apiProducts] = await Promise.all([
            getInventoryStock(),
            canViewProducts ? getAllProductsForAdmin() : Promise.resolve([] as ApiProduct[]),
          ]);
          const mappedInventory = mapApiInventory(stock, apiProducts);
          if (isStale()) return;
          setInventory(mappedInventory);
          safeSetItem(STORAGE_KEYS.INVENTORY, JSON.stringify(mappedInventory));
        } catch {
          if (!isStale()) setInventory([]);
        }
      } else if (!isStale()) {
        setInventory([]);
      }

      if (canViewOrders) {
        const ordersRes = await getOrders({ limit: 100 }).catch(() => null);
        if (isStale()) return;
        if (ordersRes?.data) {
          const mapped = ordersRes.data.map(mapApiOrder);
          setOrders(mapped);
          safeSetItem(STORAGE_KEYS.ORDERS, JSON.stringify(mapped));
        } else {
          setOrders([]);
        }
      } else if (!isStale()) {
        setOrders([]);
      }

      if (canViewCustomers) {
        const customersRes = await getCustomers({ limit: 100 }).catch(() => null);
        if (isStale()) return;
        if (customersRes?.data) {
          const mapped = customersRes.data.map(mapApiCustomer);
          setCustomers(mapped);
          safeSetItem(STORAGE_KEYS.CUSTOMERS, JSON.stringify(mapped));
        } else {
          setCustomers([]);
        }
      } else if (!isStale()) {
        setCustomers([]);
      }
    } finally {
      if (!isStale()) setIsLoading(false);
    }
  }, [currentUser?.rol]);

  useEffect(() => {
    if (currentUser && backendOnline && getAccessToken()) {
      void refreshData().catch(() => {});
    }
  }, [currentUser, backendOnline, refreshData]);

  // ---- LOGIN ----
  const login = useCallback(async (email: string, password: string): Promise<boolean | { ok: false; message: string }> => {
    try {
      const apiUser = await loginUser({ email, password });
      setBackendOnline(true);
      if (!INTERNAL_ROLES.has(apiUser.role)) {
        clearTokens();
        return { ok: false, message: 'Esta cuenta pertenece a clientes. Usa el inicio de sesión de la tienda.' };
      }

      const adminUser = mapAdminUser(apiUser);
      setCurrentUser(adminUser);
      localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(adminUser));
      return true;
    } catch (error) {
      if (error instanceof ApiError) {
        setBackendOnline(true);
        clearTokens();
        return { ok: false, message: error.errors?.join(' ') || error.message };
      }
      setBackendOnline(false);
    }

    // Offline demo login.
    const user = MOCK_USERS.find(
      candidate =>
        candidate.email === email.toLowerCase() &&
        password === DEMO_ADMIN_PASSWORD,
    );
    if (user) {
      setCurrentUser(user);
      localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user));
      return true;
    }
    return false;
  }, []);

  const logout = useCallback(() => {
    if (backendOnline && getAccessToken()) {
      logoutUser().catch(() => {});
    }
    resetAdminSession();
    clearTokens();
    localStorage.removeItem(STORAGE_KEYS.USER);
    window.history.replaceState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    window.dispatchEvent(new Event('app:navigate'));
  }, [backendOnline, resetAdminSession]);

  // ---- Product CRUD ----
  const addProduct = useCallback(async (product: Omit<Product, 'id'>) => {
    if (backendOnline && getAccessToken()) {
      const slugBase = product.nombre
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const created = await apiCreateProduct({
        name: product.nombre,
        slug: `${slugBase}-${Date.now()}`,
        description: product.descripcion,
        category: product.categoria,
        price: product.precio,
        cost: product.precioCosto,
        image_url: product.imagen,
        images: product.imagenes?.filter(Boolean),
        variant_image_url: product.imagen,
        variant_images: product.imagenes?.filter(Boolean),
        variant_name: product.presentacion,
        presentation_number: product.presentacionNumero,
        presentation_unit: product.presentacionUnidad,
        sku: product.codigo,
        variant_attributes: {
          type: product.tipo,
          ...(product.marca ? { brand: product.marca } : {}),
          ...(product.beneficios ? { benefits: product.beneficios } : {}),
          ...(product.modoDeUso ? { how_to_use: product.modoDeUso } : {}),
          ...(product.ingredientes ? { ingredients: product.ingredientes } : {}),
        },
        is_active: product.estado === 'activo',
      });
      const variant = created.variants.find(item => item.is_active) ?? created.variants[0];
      if (variant) {
        try {
          const stock = await createInitialStock(variant.id, product.stockMinimo ?? 10);
          if (stock && product.stockInicial && product.stockInicial > 0) {
            await setInventoryQuantity(
              { variantId: variant.id, locationId: stock.locationId, quantity: 0 },
              product.stockInicial,
              'Stock inicial al crear el producto',
            );
          }
        } catch {
          // Quien crea el producto puede no tener permiso de edición de
          // Inventario (p.ej. un Vendedor, que solo tiene lectura ahí): el
          // producto ya quedó creado, solo se omite el stock inicial, que
          // alguien con acceso a Inventario puede completar después.
        }
      }
      // Inserta el producto recién creado de inmediato en el estado local: no
      // depende de que el refresh posterior lo traiga bien a la primera (evita
      // el parpadeo "aparece y desaparece" si hay lag de propagación en el backend).
      const mappedNewProduct = mapApiProduct(created);
      setProducts(prev => (
        prev.some(p => p.id === mappedNewProduct.id) ? prev : [...prev, mappedNewProduct]
      ));
      void refreshData();
      return;
    }

    const newProduct: Product = {
      ...product,
      id: Date.now().toString(),
      fechaCreacion: new Date().toISOString(),
    };
    setProducts(prev => [...prev, newProduct]);
    setInventory(prev => [
      ...prev,
      {
        id: Date.now().toString(),
        productoId: newProduct.id,
        stockActual: newProduct.stockInicial ?? 0,
        stockMinimo: newProduct.stockMinimo ?? 10,
        ubicacion: 'Bodega Principal',
      },
    ]);
  }, [backendOnline, refreshData]);

  const updateProduct = useCallback(async (id: string, updates: Partial<Product>) => {
    if (backendOnline && getAccessToken()) {
      const hasAttrUpdate = updates.tipo !== undefined || updates.marca !== undefined
        || updates.beneficios !== undefined || updates.modoDeUso !== undefined
        || updates.ingredientes !== undefined;
      await apiUpdateProduct(id, {
        name: updates.nombre,
        description: updates.descripcion,
        category: updates.categoria,
        price: updates.precio,
        cost: updates.precioCosto,
        image_url: updates.imagen,
        images: updates.imagenes?.filter(Boolean),
        variant_id: updates.varianteId,
        variant_name: updates.presentacion,
        presentation_number: updates.presentacionNumero,
        presentation_unit: updates.presentacionUnidad,
        sku: updates.codigo,
        variant_attributes: hasAttrUpdate ? {
          ...(updates.tipo !== undefined ? { type: updates.tipo } : {}),
          ...(updates.marca !== undefined ? { brand: updates.marca } : {}),
          ...(updates.beneficios !== undefined ? { benefits: updates.beneficios } : {}),
          ...(updates.modoDeUso !== undefined ? { how_to_use: updates.modoDeUso } : {}),
          ...(updates.ingredientes !== undefined ? { ingredients: updates.ingredientes } : {}),
        } : undefined,
        is_active: updates.estado !== undefined ? updates.estado === 'activo' : undefined,
      });
      if (updates.stockMinimo !== undefined) {
        try {
          const stock = inventory.find(item => item.productoId === id);
          if (stock) {
            await updateStockMinimum(stock.id, updates.stockMinimo);
          } else {
            const apiProducts = await getAllProductsForAdmin();
            const apiProduct = apiProducts.find(item => item.id === id);
            const variant = apiProduct?.variants.find(item => item.is_active) ?? apiProduct?.variants[0];
            if (variant) {
              // El estado local `inventory` puede estar desactualizado y no
              // reflejar un Stock que ya existe en el backend; se confirma
              // directamente contra el backend antes de crear uno nuevo, ya
              // que (variant, location) es único y un POST duplicado falla.
              const existingStock = await findStockByVariant(variant.id);
              if (existingStock) {
                await updateStockMinimum(existingStock.id, updates.stockMinimo);
              } else {
                await createInitialStock(variant.id, updates.stockMinimo);
              }
            }
          }
        } catch {
          // Igual que en addProduct: sin permiso de edición de Inventario
          // (p.ej. un Vendedor), el producto sí se actualiza, solo se omite
          // el ajuste de stock mínimo.
        }
      }
      // Igual que en addProduct: refleja el cambio de inmediato para evitar
      // parpadeo mientras el refresh en background confirma contra el backend.
      setProducts(prev => prev.map(p => (p.id === id ? { ...p, ...updates } : p)));
      void refreshData();
      return;
    }
    setProducts(prev => prev.map(p => (p.id === id ? { ...p, ...updates } : p)));
    if (updates.stockMinimo !== undefined) {
      setInventory(prev => prev.map(item => (
        item.productoId === id ? { ...item, stockMinimo: updates.stockMinimo! } : item
      )));
    }
  }, [backendOnline, refreshData, inventory]);

  const deleteProduct = useCallback(async (id: string) => {
    if (backendOnline && getAccessToken()) {
      await apiDeleteProduct(id);
      await refreshData();
      return;
    }
    setProducts(prev => prev.filter(p => p.id !== id));
    setInventory(prev => prev.filter(i => i.productoId !== id));
  }, [backendOnline, refreshData]);

  const updateInventory = useCallback(async (inventoryId: string, stock: number) => {
    if (backendOnline && getAccessToken()) {
      const inventoryItem = inventory.find(item => item.id === inventoryId);
      if (!inventoryItem?.varianteId || !inventoryItem.ubicacionId) {
        throw new Error('No se encontró la ubicación de inventario seleccionada.');
      }
      await setInventoryQuantity({
        variantId: inventoryItem.varianteId,
        locationId: inventoryItem.ubicacionId,
        quantity: inventoryItem.stockActual,
      }, stock);
      await refreshData();
      return;
    }
    setInventory(prev =>
      prev.map(inv => inv.id === inventoryId ? { ...inv, stockActual: stock } : inv),
    );
  }, [backendOnline, inventory, refreshData]);

  // ---- Order status update ----
  const updateOrderStatus = useCallback(async (orderId: string, status: Order['estado']) => {
    const statusMap: Record<Order['estado'], string> = {
      pendiente: 'pending',
      confirmado: 'confirmed',
      procesando: 'processing',
      empacado: 'packed',
      pagado: 'paid',
      enviado: 'shipped',
      en_camino: 'in_transit',
      entregado: 'delivered',
      cancelado: 'cancelled',
      devuelto: 'returned',
      fallido: 'failed',
    };

    if (backendOnline && getAccessToken()) {
      try {
        await apiUpdateOrderStatus(orderId, { status: statusMap[status] as 'pending' });
      } catch { /* fallback */ }
    }
    setOrders(prev => prev.map(o => (o.id === orderId ? { ...o, estado: status } : o)));
  }, [backendOnline]);

  const addCustomer = async (customer: Omit<Customer, 'id' | 'totalCompras'>) => {
    if (backendOnline && getAccessToken()) {
      const created = await apiCreateCustomer({
        document_type: customer.tipoDocumento,
        document_number: customer.documento,
        ...splitCustomerName(customer.nombre),
        email: customer.email,
        phone: customer.telefono,
        address: customer.direccion,
        city: customer.ciudad,
        purchase_mode: customer.modoCompra,
        is_active: true,
      });
      setCustomers(prev => [...prev, mapApiCustomer(created)]);
      return;
    }

    const newCustomer: Customer = { ...customer, id: Date.now().toString(), totalCompras: 0 };
    setCustomers(prev => [...prev, newCustomer]);
  };

  const updateCustomer = async (id: string, updates: Partial<Customer>) => {
    if (backendOnline && getAccessToken()) {
      const updated = await apiUpdateCustomer(id, {
        ...(updates.tipoDocumento !== undefined ? { document_type: updates.tipoDocumento } : {}),
        ...(updates.documento !== undefined ? { document_number: updates.documento } : {}),
        ...(updates.nombre !== undefined ? splitCustomerName(updates.nombre) : {}),
        ...(updates.email !== undefined ? { email: updates.email } : {}),
        ...(updates.telefono !== undefined ? { phone: updates.telefono } : {}),
        ...(updates.direccion !== undefined ? { address: updates.direccion } : {}),
        ...(updates.ciudad !== undefined ? { city: updates.ciudad } : {}),
        ...(updates.modoCompra !== undefined ? { purchase_mode: updates.modoCompra } : {}),
      });
      setCustomers(prev => prev.map(customer => (
        customer.id === id ? mapApiCustomer(updated) : customer
      )));
      return;
    }

    setCustomers(prev => prev.map(customer => (
      customer.id === id ? { ...customer, ...updates } : customer
    )));
  };

  const deleteCustomer = async (id: string) => {
    if (backendOnline && getAccessToken()) {
      await apiDeleteCustomer(id);
    }
    setCustomers(prev => prev.filter(customer => customer.id !== id));
  };

  return (
    <AdminContext.Provider
      value={{
        currentUser,
        products,
        inventory,
        orders,
        payments,
        customers,
        isLoading,
        backendOnline,
        login,
        logout,
        addProduct,
        updateProduct,
        deleteProduct,
        updateInventory,
        updateOrderStatus,
        addCustomer,
        updateCustomer,
        deleteCustomer,
        refreshData,
      }}
    >
      {children}
    </AdminContext.Provider>
  );
}

export function useAdmin() {
  const context = useContext(AdminContext);
  if (!context) throw new Error('useAdmin must be used within AdminProvider');
  return context;
}
