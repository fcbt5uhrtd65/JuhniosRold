import { useEffect, useState } from 'react';
import { useAdmin } from '../../contexts/AdminContext';
import { AdminLogin } from './AdminLogin';
import { AdminLayout } from './AdminLayout';
import { AdminDashboard } from './AdminDashboard';
import { AdminProducts } from './AdminProducts';
import { AdminRawMaterials } from './AdminRawMaterials';
import { AdminInventory } from './AdminInventory';
import { AdminInventarioProduccion } from './AdminInventarioProduccion';
import { AdminManufacturing } from './AdminManufacturing';
import { AdminOrders } from './AdminOrders';
import { AdminCustomers } from './AdminCustomers';
import { AdminPayments } from './AdminPayments';
import { AdminReports } from './AdminReports';
import { AdminPayroll } from './AdminPayroll';
import { AdminHR } from './AdminHR';
import { AdminLegal } from './AdminLegal';
import { AdminEmployeePortal } from './AdminEmployeePortal';
import { AdminEmployeePayslips } from './AdminEmployeePayslips';
import { AdminEmployeeCompanyDocuments } from './AdminEmployeeCompanyDocuments';
import { AdminEmployeeSettings } from './AdminEmployeeSettings';
import { AdminEmergencyContacts } from './AdminEmergencyContacts';
import { AdminLoans } from './AdminLoans';
import { AdminPaymentAccounts } from './AdminPaymentAccounts';
import { AdminCosts } from './AdminCosts';
import { AdminRoles } from './AdminRoles';
import { AdminComponents } from './AdminComponents';
import { AdminReferrals } from './AdminReferrals';
import { AdminShipping } from './AdminShipping';
import { AdminFlipbookCatalogs } from './AdminFlipbookCatalogs';
import { AdminSellerDiscount } from './AdminSellerDiscount';

function getDefaultViewForRole(role?: string) {
  switch (role) {
    case 'RRHH':
      return 'hr';
    case 'PEDIDOS':
      return 'orders';
    case 'EMPLEADO':
      return 'employee-portal';
    case 'SELLER':
      return 'dashboard';
    case 'DISTRIBUTOR':
      return 'orders';
    case 'PLANEACION':
    case 'DISPENSADOR':
    case 'VERIFICADOR_DISPENSACION':
    case 'OPERARIO_PRODUCCION':
    case 'SUPERVISOR_PRODUCCION':
    case 'OPERARIO_LLENADO':
    case 'OPERARIO_ACONDICIONAMIENTO':
    case 'ASEGURAMIENTO_CALIDAD':
    case 'CONTROL_CALIDAD':
    case 'DIRECTOR_TECNICO':
    case 'AUDITOR':
      return 'manufacturing';
    case 'CONTABILIDAD':
    case 'TESORERIA':
      return 'loans';
    case 'ADMIN':
    default:
      return 'dashboard';
  }
}

export function Admin() {
  const { currentUser } = useAdmin();

  // El panel conserva su propia tipografía (ver styles/fonts.css).
  useEffect(() => {
    document.documentElement.classList.add('panel');
    return () => document.documentElement.classList.remove('panel');
  }, []);
  const [currentView, setCurrentView] = useState(getDefaultViewForRole(currentUser?.rol));
  const [inventorySearch, setInventorySearch] = useState('');

  useEffect(() => {
    setCurrentView(getDefaultViewForRole(currentUser?.rol));
  }, [currentUser?.rol]);

  if (!currentUser) {
    return <AdminLogin />;
  }

  const goToInventory = (search: string) => {
    setInventorySearch(search);
    setCurrentView('inventory');
  };

  const renderView = () => {
    switch (currentView) {
      case 'dashboard':
        return <AdminDashboard />;
      case 'products':
        return <AdminProducts onViewInInventory={goToInventory} />;
      case 'raw-materials':
        return <AdminRawMaterials />;
      case 'flipbook-catalogs':
        return <AdminFlipbookCatalogs />;
      case 'inventory':
        return <AdminInventory initialSearch={inventorySearch} />;
      case 'inventory-production':
        return <AdminInventarioProduccion />;
      case 'manufacturing':
        return <AdminManufacturing />;
      case 'orders':
        return <AdminOrders />;
      case 'customers':
        return <AdminCustomers />;
      case 'payments':
        return <AdminPayments />;
      case 'reports':
        return <AdminReports />;
      case 'payroll':
        return <AdminPayroll />;
      case 'hr':
        return <AdminHR />;
      case 'legal':
        return <AdminLegal />;
      case 'employee-portal':
        return <AdminEmployeePortal />;
      case 'employee-payslips':
        return <AdminEmployeePayslips />;
      case 'company-documents':
        return <AdminEmployeeCompanyDocuments />;
      case 'emergency-contacts':
        return <AdminEmergencyContacts />;
      case 'employee-settings':
        return <AdminEmployeeSettings />;
      case 'loans':
        return <AdminLoans />;
      case 'payment-accounts':
        return <AdminPaymentAccounts />;
      case 'costs':
        return <AdminCosts />;
      case 'roles':
        return <AdminRoles />;
      case 'components':
        return <AdminComponents />;
      case 'referrals':
        return <AdminReferrals />;
      case 'shipping':
        return <AdminShipping />;
      case 'seller-discount':
        return <AdminSellerDiscount />;
      default:
        return <AdminDashboard />;
    }
  };

  return (
    <AdminLayout currentView={currentView} onViewChange={setCurrentView}>
      {renderView()}
    </AdminLayout>
  );
}
