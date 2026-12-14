const PUBLIC_APP_ORIGIN = 'https://super-teachy.github.io';

function isPrivateIpv4(hostname: string): boolean {
  const octets = hostname.split('.');
  if (
    octets.length !== 4 ||
    octets.some((octet) => !/^\d{1,3}$/.test(octet) || Number(octet) > 255)
  ) {
    return false;
  }

  const [first, second] = octets.map(Number);
  return (
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31)
  );
}

export function isAllowedCorsOrigin(origin: string): boolean {
  if (origin === PUBLIC_APP_ORIGIN) return true;

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }

  const hostname = url.hostname.toLowerCase();
  if (url.protocol === 'capacitor:') return hostname === 'localhost';
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    isPrivateIpv4(hostname)
  );
}
