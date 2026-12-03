import { Link } from 'react-router';
import AuthCard from '../../../components/auth/AuthCard';
import StaffSignInForm from '../../../components/auth/StaffSignInForm';
import { PATHS } from '../../../routes/paths';
import { useCompanyName } from '../../../hooks/useSettings';

/** Sign-in for the one SwiftDrop admin, whose credentials come from ADMIN_EMAIL / ADMIN_PASSWORD. */
export default function AdminLoginPage() {
  const companyName = useCompanyName();
  return (
    <AuthCard
      backTo={PATHS.home}
      title="Admin Portal"
      subtitle="Sign in to manage dispatch, couriers and merchants"
      footer={
        <>
          Not a {companyName} admin?{' '}
          <Link to={PATHS.login} className="font-semibold text-brand-600 hover:text-brand-700">
            Go to the main sign-in
          </Link>
        </>
      }
    >
      <StaffSignInForm portal="ADMIN" showForgotPassword={false} />
    </AuthCard>
  );
}
