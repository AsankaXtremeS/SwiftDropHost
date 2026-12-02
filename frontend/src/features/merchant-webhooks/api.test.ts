import { apiClient } from '../../api/client';
import { merchantWebhooksApi, type WebhookDelivery } from './api';

jest.mock('../../api/client', () => ({
  apiClient: { get: jest.fn(), put: jest.fn(), post: jest.fn() },
}));

const client = jest.mocked(apiClient);

const DELIVERY: WebhookDelivery = {
  deliveryId: 'd1',
  parcelId: 'p1',
  eventType: 'PARCEL_STATUS_CHANGED',
  status: 'DELIVERED',
  retryCount: 0,
  lastAttemptAt: null,
  lastHttpStatus: 200,
  lastResponseExcerpt: null,
  lastErrorMessage: null,
  nextRetryAt: null,
  deliveredAt: '2026-11-18T10:00:00Z',
  createdAt: '2026-11-18T10:00:00Z',
};

beforeEach(() => {
  jest.clearAllMocks();
});

test('normalizes Spring Page pagination fields without changing the backend response contract', async () => {
  client.get.mockResolvedValue({
    data: { content: [DELIVERY], size: 10, number: 0, totalElements: 11, totalPages: 2 },
  });

  await expect(merchantWebhooksApi.listDeliveries(0)).resolves.toEqual({
    content: [DELIVERY],
    page: { size: 10, number: 0, totalElements: 11, totalPages: 2 },
  });
  expect(client.get).toHaveBeenCalledWith('/merchant/webhook/deliveries', {
    params: { page: 0, size: 10 },
  });
});

test('accepts a nested paged response and forwards status filters', async () => {
  client.get.mockResolvedValue({
    data: {
      content: [DELIVERY],
      page: { size: 10, number: 0, totalElements: 1, totalPages: 1 },
    },
  });

  await expect(merchantWebhooksApi.listDeliveries(0, 'DELIVERED')).resolves.toMatchObject({
    content: [DELIVERY],
    page: { totalPages: 1 },
  });
  expect(client.get).toHaveBeenCalledWith('/merchant/webhook/deliveries', {
    params: { page: 0, size: 10, status: 'DELIVERED' },
  });
});

test('rejects malformed delivery records and pagination with a visible API error', async () => {
  client.get
    .mockResolvedValueOnce({
      data: {
        content: [{}],
        size: 10,
        number: 0,
        totalElements: 1,
        totalPages: 1,
      },
    })
    .mockResolvedValue({
      data: { content: [], size: 10, number: 0, totalElements: 0, totalPages: 'unknown' },
    });

  await expect(merchantWebhooksApi.listDeliveries(0)).rejects.toMatchObject({
    name: 'ApiRequestError',
    message: expect.stringContaining('unexpected response'),
  });
  await expect(merchantWebhooksApi.listDeliveries(0)).rejects.toMatchObject({
    name: 'ApiRequestError',
    message: expect.stringContaining('invalid pagination'),
  });
  expect(client.get).toHaveBeenCalledTimes(2);
});
