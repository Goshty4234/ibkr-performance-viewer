import { redirect } from 'next/navigation';
import { isLocalMode } from '@/lib/local-db/mode';
import LoginForm from './LoginForm';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  // Local mode has no sign-in: the site opens directly on the owner's account.
  if (isLocalMode()) redirect('/');
  return <LoginForm />;
}
