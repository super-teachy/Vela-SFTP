export const AES_GCM_TAG_BYTES = 16;

export function getRelayFileReservationBytes(size: number, totalChunks: number): number | null {
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(totalChunks) || totalChunks < 1) {
    return null;
  }

  const reservation = size + totalChunks * AES_GCM_TAG_BYTES;
  return Number.isSafeInteger(reservation) ? reservation : null;
}

export function canReserveRelayStorage(
  reservedBytes: number,
  requestedBytes: number,
  limitBytes: number
): boolean {
  return (
    Number.isSafeInteger(reservedBytes) &&
    Number.isSafeInteger(requestedBytes) &&
    Number.isSafeInteger(limitBytes) &&
    reservedBytes >= 0 &&
    requestedBytes >= 0 &&
    requestedBytes <= limitBytes - reservedBytes
  );
}
