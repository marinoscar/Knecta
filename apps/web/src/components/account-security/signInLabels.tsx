// Names and icons of the sign-in methods, shared by the security, users and
// authentication screens. Icons come from the theme's text colours (no hex).
import GoogleIcon from '@mui/icons-material/Google';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import MicrosoftIcon from '@mui/icons-material/Microsoft';
import type { SvgIconProps } from '@mui/material';
import type { ElementType } from 'react';

export const METHOD_LABEL: Record<string, string> = {
  google: 'Google',
  microsoft: 'Microsoft',
  local: 'Password',
  password: 'Email and password',
};

const METHOD_ICON: Record<string, ElementType> = {
  google: GoogleIcon,
  microsoft: MicrosoftIcon,
  local: LockOutlinedIcon,
  password: LockOutlinedIcon,
};

export function methodLabel(method: string): string {
  return METHOD_LABEL[method] ?? method.charAt(0).toUpperCase() + method.slice(1);
}

export function MethodIcon({ method, ...props }: { method: string } & SvgIconProps) {
  const Icon = METHOD_ICON[method] ?? LockOutlinedIcon;
  return <Icon aria-hidden {...props} />;
}

/** "Google or Microsoft", "Google", "single sign-on". */
export function ssoList(providers: readonly string[]): string {
  if (providers.length === 0) return 'single sign-on';
  const names = providers.map(methodLabel);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/** "Maria" from "María López" or the email's local part. */
export function firstName(displayName: string | null | undefined, email: string): string {
  const name = displayName?.trim();
  if (name) return name.split(/\s+/)[0];
  return email.split('@')[0];
}
