import { apiClient } from '../../api/client';
import { ApiRequestError, request } from '../../api/errors';
import type { Paged } from '../../types/parcel';

export interface WebhookSettings {
  webhookId: string;
  endpointUrl: string;
  eventTypes: string[];
  active: boolean;
  signingSecret: string | null;
  createdAt: string;
}

export interface UpdateWebhookSettings {
  endpointUrl: string;
  eventTypes: string[];
  active: boolean;
}

export type WebhookDeliveryStatus = 'PENDING' | 'DELIVERED' | 'FAILED';

export interface WebhookDelivery {
  deliveryId: string;
  parcelId: string;
  trackingNumber?: string | null;
  eventType: string;
  status: WebhookDeliveryStatus;
  retryCount: number;
  lastAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastResponseExcerpt: string | null;
  lastErrorMessage: string | null;
  nextRetryAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface WebhookTestResult {
  delivered: boolean;
  httpStatus: number | null;
  responseExcerpt: string | null;
  errorMessage: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isWebhookDelivery(value: unknown): value is WebhookDelivery {
  return (
    isRecord(value) &&
    typeof value.deliveryId === 'string' &&
    typeof value.parcelId === 'string' &&
    typeof value.eventType === 'string' &&
    (value.status === 'PENDING' || value.status === 'DELIVERED' || value.status === 'FAILED') &&
    typeof value.retryCount === 'number' &&
    Number.isInteger(value.retryCount)
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function normalizeDeliveriesPage(value: unknown): Paged<WebhookDelivery> {
  if (!isRecord(value) || !Array.isArray(value.content)) {
    throw new ApiRequestError(
      'The delivery log returned an unexpected response. Please try again.',
    );
  }
  const content = value.content.filter(isWebhookDelivery);
  if (content.length !== value.content.length) {
    throw new ApiRequestError(
      'The delivery log returned an unexpected response. Please try again.',
    );
  }

  const page = isRecord(value.page) ? value.page : value;
  const size = page.size;
  const number = page.number;
  const totalElements = page.totalElements;
  const totalPages = page.totalPages;
  if (
    !isNonNegativeInteger(size) ||
    !isNonNegativeInteger(number) ||
    !isNonNegativeInteger(totalElements) ||
    !isNonNegativeInteger(totalPages)
  ) {
    throw new ApiRequestError(
      'The delivery log returned invalid pagination details. Please try again.',
    );
  }

  return {
    content,
    page: {
      size,
      number,
      totalElements,
      totalPages,
    },
  };
}

const EMPTY_SETTINGS: WebhookSettings = {
  webhookId: '',
  endpointUrl: '',
  eventTypes: [],
  active: false,
  signingSecret: null,
  createdAt: '',
};

export const merchantWebhooksApi = {
  async get(): Promise<WebhookSettings> {
    try {
      return await request(() => apiClient.get<WebhookSettings>('/merchant/webhook'));
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 404) return EMPTY_SETTINGS;
      throw error;
    }
  },

  update: (settings: UpdateWebhookSettings) =>
    request(() => apiClient.put<WebhookSettings>('/merchant/webhook', settings)),

  rotateSecret: () =>
    request(() => apiClient.post<WebhookSettings>('/merchant/webhook/rotate-secret')),

  listDeliveries: async (page: number, status?: WebhookDeliveryStatus) => {
    const response = await request<unknown>(() =>
      apiClient.get<unknown>('/merchant/webhook/deliveries', {
        params: { page, size: 10, ...(status ? { status } : {}) },
      }),
    );
    return normalizeDeliveriesPage(response);
  },

  retryDelivery: (deliveryId: string) =>
    request(() =>
      apiClient.post<WebhookDelivery>(`/merchant/webhook/deliveries/${deliveryId}/retry`),
    ),

  sendTest: () => request(() => apiClient.post<WebhookTestResult>('/merchant/webhook/test')),
};
