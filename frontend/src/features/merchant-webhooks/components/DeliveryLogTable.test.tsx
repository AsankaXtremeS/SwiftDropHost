import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { merchantWebhooksApi, type WebhookDelivery } from '../api';
import DeliveryLogTable from './DeliveryLogTable';

jest.mock('../api', () => ({
  merchantWebhooksApi: {
    listDeliveries: jest.fn(),
    retryDelivery: jest.fn(),
    sendTest: jest.fn(),
  },
}));

const api = jest.mocked(merchantWebhooksApi);

const DELIVERY: WebhookDelivery = {
  deliveryId: 'd1',
  parcelId: 'p1',
  trackingNumber: 'SD123456789',
  eventType: 'PARCEL_STATUS_CHANGED',
  status: 'FAILED',
  retryCount: 1,
  lastAttemptAt: '2026-11-18T10:00:00Z',
  lastHttpStatus: 500,
  lastResponseExcerpt: 'server error',
  lastErrorMessage: 'Webhook endpoint returned HTTP 500',
  nextRetryAt: null,
  deliveredAt: null,
  createdAt: '2026-11-18T10:00:00Z',
};

function paged(content: WebhookDelivery[], totalPages = 1) {
  return {
    content,
    page: { size: 10, number: 0, totalElements: content.length, totalPages },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  api.listDeliveries.mockResolvedValue(paged([DELIVERY], 2));
  api.retryDelivery.mockResolvedValue(DELIVERY);
  api.sendTest.mockResolvedValue({
    delivered: true,
    httpStatus: 200,
    responseExcerpt: 'ok',
    errorMessage: null,
  });
});

afterEach(() => {
  jest.useRealTimers();
});

test('shows delivery records, preserves filters through pagination, and retries failures', async () => {
  const user = userEvent.setup();
  render(<DeliveryLogTable />);

  const row = (await screen.findByText('SD123456789')).closest('tr');
  expect(row).not.toBeNull();
  expect(within(row!).getByText('500')).toBeInTheDocument();
  expect(api.listDeliveries).toHaveBeenCalledWith(0, undefined);

  await user.selectOptions(screen.getByLabelText('Status'), 'DELIVERED');
  await waitFor(() => expect(api.listDeliveries).toHaveBeenLastCalledWith(0, 'DELIVERED'));

  await user.selectOptions(screen.getByLabelText('Status'), 'PENDING');
  await waitFor(() => expect(api.listDeliveries).toHaveBeenLastCalledWith(0, 'PENDING'));

  await user.selectOptions(screen.getByLabelText('Status'), 'FAILED');
  await waitFor(() => expect(api.listDeliveries).toHaveBeenLastCalledWith(0, 'FAILED'));

  await user.click(screen.getByRole('button', { name: 'Next page' }));
  await waitFor(() => expect(api.listDeliveries).toHaveBeenLastCalledWith(1, 'FAILED'));

  await user.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Webhook retry queued.')).toBeInTheDocument();
  expect(api.retryDelivery).toHaveBeenCalledWith('d1');
});

test('displays the empty state and distinguishes non-persisted test-event results', async () => {
  api.listDeliveries.mockResolvedValue(paged([]));
  render(<DeliveryLogTable />);

  expect(await screen.findByText('No webhook deliveries')).toBeInTheDocument();
  expect(
    screen.getByText(/Test-event results are shown temporarily above and are not persisted/),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Send test event' }));
  expect(await screen.findByText('Test event delivered successfully.')).toBeInTheDocument();
  expect(screen.getByText('No webhook deliveries')).toBeInTheDocument();
});

test('polls for new deliveries without showing a loading flicker', async () => {
  jest.useFakeTimers();
  api.listDeliveries
    .mockResolvedValueOnce(paged([]))
    .mockResolvedValueOnce(paged([DELIVERY]))
    .mockResolvedValue(
      paged([{ ...DELIVERY, status: 'DELIVERED', retryCount: 2, lastHttpStatus: 200 }]),
    );
  render(<DeliveryLogTable />);

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.getByText('No webhook deliveries')).toBeInTheDocument();
  expect(screen.queryByText('Loading delivery log...')).not.toBeInTheDocument();

  await act(async () => {
    await jest.advanceTimersByTimeAsync(5_000);
  });
  const row = screen.getByText('SD123456789').closest('tr');
  expect(row).not.toBeNull();
  expect(within(row!).getByText('Failed')).toBeInTheDocument();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(5_000);
  });
  expect(within(row!).getByText('Delivered')).toBeInTheDocument();
  expect(api.listDeliveries).toHaveBeenCalledTimes(3);
});

test('offers retry after a delivery-list error and does not stay in loading state', async () => {
  api.listDeliveries
    .mockRejectedValueOnce(new Error('request failed'))
    .mockResolvedValue(paged([]));
  const user = userEvent.setup();
  render(<DeliveryLogTable />);

  expect(await screen.findByRole('button', { name: /Try again/i })).toBeInTheDocument();
  expect(screen.queryByText('Loading delivery log...')).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: /Try again/i }));
  expect(await screen.findByText('No webhook deliveries')).toBeInTheDocument();
});
