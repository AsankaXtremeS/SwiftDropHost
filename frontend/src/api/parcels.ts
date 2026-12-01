import type {
  AdminParcelCounts,
  AdminParcelDetail,
  AdminParcelNote,
  AdminParcelRow,
  CustomerParcelDetail,
  CustomerParcelSummary,
  Paged,
  ParcelsApi,
  ParcelUpdate,
  StatusCounts,
} from '../types/parcel';
import type { BookingApi, BookingConfirmation, FeeEstimate } from '../types/booking';
import { isMockApiEnabled } from '../utils/env';
import { apiClient } from './client';
import { ApiRequestError, request } from './errors';
import { mockBookingApi } from './mock/mockBookingApi';
import { mockParcelsApi } from './mock/mockParcelsApi';

/** Treats 404 as "not found" (null) so pages can show their not-found state. */
async function orNull<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
}

const httpParcelsApi: ParcelsApi = {
  getMyCounts: () => request(() => apiClient.get<StatusCounts>('/customer/parcels/counts')),

  listMyParcels: (filters) =>
    request(() =>
      apiClient.get<Paged<CustomerParcelSummary>>('/customer/parcels', { params: filters }),
    ),

  getMyParcel: (trackingNumber) =>
    orNull(() =>
      request(() =>
        apiClient.get<CustomerParcelDetail>(
          `/customer/parcels/by-tracking-number/${encodeURIComponent(trackingNumber)}`,
        ),
      ),
    ),

  downloadReceipt: (parcelId) =>
    request(() =>
      apiClient.get<Blob>(`/customer/parcels/${encodeURIComponent(parcelId)}/receipt`, {
        responseType: 'blob',
      }),
    ),

  updateMyParcel: (parcelId: string, update: ParcelUpdate) =>
    request(() =>
      apiClient.patch<CustomerParcelDetail>(
        `/customer/parcels/${encodeURIComponent(parcelId)}`,
        update,
      ),
    ),

  getAdminCounts: () => request(() => apiClient.get<AdminParcelCounts>('/admin/parcels/counts')),

  listAdminParcels: (filters) =>
    request(() => apiClient.get<Paged<AdminParcelRow>>('/admin/parcels', { params: filters })),

  getAdminParcel: (parcelId) =>
    orNull(() =>
      request(() =>
        apiClient.get<AdminParcelDetail>(`/admin/parcels/${encodeURIComponent(parcelId)}`),
      ),
    ),

  updateAdminParcel: (parcelId: string, update: ParcelUpdate) =>
    request(() =>
      apiClient.patch<AdminParcelDetail>(`/admin/parcels/${encodeURIComponent(parcelId)}`, update),
    ),

  addAdminNote: (parcelId: string, text: string) =>
    request(() =>
      apiClient.post<AdminParcelNote>(`/admin/parcels/${encodeURIComponent(parcelId)}/notes`, {
        text,
      }),
    ),

  downloadAdminReceipt: (parcelId: string) =>
    request(() =>
      apiClient.get<Blob>(`/admin/parcels/${encodeURIComponent(parcelId)}/receipt`, {
        responseType: 'blob',
      }),
    ),
};

/** Customer and admin parcel screens. Uses sample data until the parcel endpoints are built. */
export const parcelsApi: ParcelsApi = isMockApiEnabled() ? mockParcelsApi : httpParcelsApi;

/**
 * Admin "Add Parcel": the booking calls for one customer (by email), in the shape the booking steps
 * use. Create it once per email (e.g. with useMemo) so the review step doesn't fetch again.
 */
export function adminBookingApi(customerEmail: string): BookingApi {
  if (isMockApiEnabled()) return mockBookingApi;
  return {
    estimate: (booking) =>
      request(() =>
        apiClient.post<FeeEstimate>('/admin/parcels/estimate', { customerEmail, booking }),
      ),
    book: (booking) =>
      request(() =>
        apiClient.post<BookingConfirmation>('/admin/parcels', { customerEmail, booking }),
      ),
  };
}
