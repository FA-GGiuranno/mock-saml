const splitDomains = (value: string | undefined): string[] =>
  (value || '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);

const fallbackDomains = ['example.com', 'example.org'];

const envDomains = splitDomains(process.env.ALLOWED_EMAIL_DOMAINS);
const defaultDomains = envDomains.length > 0 ? envDomains : fallbackDomains;

export function parseAllowedDomains(value: string | undefined): string[] {
  const domains = splitDomains(value);

  return domains.length > 0 ? domains : defaultDomains;
}

export function hasWildcard(allowed: string[]): boolean {
  return allowed.some((d) => d.startsWith('*'));
}

export function isAllowedEmail(email: string, allowed: string[]): boolean {
  const at = email.lastIndexOf('@');
  if (at < 0) {
    return false;
  }

  const domain = email.slice(at + 1).toLowerCase();

  return allowed.some((entry) => {
    if (entry === '*') {
      return true;
    }
    if (entry.startsWith('*.')) {
      return domain.endsWith(entry.slice(1)) && domain.length > entry.length - 1;
    }
    return domain === entry;
  });
}
