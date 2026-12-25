// API functions of the public-pack endpoints (BM.21, #258; docs/specs/BENCHMARKS.md §4.6).
import { api } from './api';
import type { InstallPublicPackBody, InstallPublicPackResponse, PublicPack, UninstallPublicPackResponse } from '../types/benchmark-public-packs';

const enc = encodeURIComponent;

/** Public packs with source, licence, size and install state (`benchmarks:read`). */
export function getPublicPacks(): Promise<PublicPack[]> {
  return api.get<PublicPack[]>('/benchmarks/public-packs');
}

/** Download, verify and install in the background (202; `benchmarks:run`). Nothing downloads without this call. */
export function installPublicPack(key: string, sampleSize: number | null): Promise<InstallPublicPackResponse> {
  const body: InstallPublicPackBody = { acknowledgeSourceAndLicence: true, sampleSize };
  return api.post<InstallPublicPackResponse>(`/benchmarks/public-packs/${enc(key)}/install`, body);
}

/** Uninstall in the background (202; `benchmarks:run`). The downloaded files stay, so a reinstall needs no download. */
export function uninstallPublicPack(key: string): Promise<UninstallPublicPackResponse> {
  return api.delete<UninstallPublicPackResponse>(`/benchmarks/public-packs/${enc(key)}`);
}
