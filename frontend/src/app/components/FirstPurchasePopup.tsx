import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X } from 'lucide-react';
import { useAdmin } from '../contexts/AdminContext';
import { useUser } from '../contexts/UserContext';

const BANNER_SRC = '/images/banners/feliz-2027.webp';

/**
 * Banner de saludo para todo el que entra: visitantes, clientes, administrador y
 * demás roles. Sale una vez por pestaña y vuelve a salir al iniciar sesión.
 */
export function FirstPurchasePopup() {
  const [isOpen, setIsOpen] = useState(false);
  const { currentUser: staffUser } = useAdmin();
  const { currentUser: customer } = useUser();
  const seenKey = `juhnios:banner-2027:${staffUser?.id ?? customer?.id ?? 'visitante'}`;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // No tapa un enlace directo a un producto ni la confirmación de un pago.
    if (params.has('producto') || window.location.pathname === '/pago/resultado') return;
    if (sessionStorage.getItem(seenKey)) return;

    const timer = setTimeout(() => setIsOpen(true), 1500);
    return () => clearTimeout(timer);
  }, [seenKey]);

  const handleClose = () => {
    sessionStorage.setItem(seenKey, 'true');
    setIsOpen(false);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label="Feliz 2027"
          className="fixed inset-0 z-[300] flex items-center justify-center bg-black/80 p-4"
          onClick={handleClose}
        >
          <motion.div
            initial={{ scale: 0.92 }}
            animate={{ scale: 1 }}
            exit={{ scale: 0.92 }}
            onClick={(e) => e.stopPropagation()}
            className="relative"
          >
            <img
              src={BANNER_SRC}
              alt="Juhnios Rold: bienvenido a un feliz 2027 y gracias por elegir belleza natural"
              width={1100}
              height={1320}
              className="block h-auto max-h-[88vh] w-auto max-w-full rounded-2xl shadow-2xl"
            />
            <button
              type="button"
              onClick={handleClose}
              aria-label="Cerrar"
              className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
            >
              <X className="h-5 w-5" strokeWidth={2} />
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
