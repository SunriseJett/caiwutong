export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim()
    : '0.1.0';

export const APP_COMMIT: string =
  typeof __APP_COMMIT__ !== 'undefined' ? __APP_COMMIT__.trim() : '';

export const APP_VERSION_LABEL: string = APP_COMMIT
  ? `v${APP_VERSION} (${APP_COMMIT})`
  : `v${APP_VERSION}`;

export function buildVersionTooltip(serverVersion?: string | null): string {
  const normalizedServer = serverVersion?.trim();
  if (normalizedServer) {
    return `前端版本 ${APP_VERSION_LABEL} · 服务端版本 v${normalizedServer}`;
  }
  return `版本 ${APP_VERSION_LABEL}`;
}
