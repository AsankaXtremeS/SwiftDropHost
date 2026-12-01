import {
  ChevronDown,
  FileText,
  Map as MapIcon,
  MapPin,
  Package,
  Pencil,
  Phone,
  RotateCcw,
  Truck,
  User,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { generatePath } from 'react-router';
import { getErrorMessage } from '../../../api/errors';
import { parcelsApi } from '../../../api/parcels';
import LoadingState from '../../../components/feedback/LoadingState';
import StateView from '../../../components/feedback/StateView';
import Alert from '../../../components/ui/Alert';
import Button from '../../../components/ui/Button';
import { PATHS } from '../../../routes/paths';
import type { AdminParcelDetail } from '../../../types/parcel';
import { cn } from '../../../utils/cn';
import { formatDateTime } from '../../../utils/date';
import ReassignDialog from '../../couriers/components/ReassignDialog';
import UnassignDialog from '../../couriers/components/UnassignDialog';
import AssignToCourierDialog from '../../dispatch/components/AssignToCourierDialog';
import CloseDeliveryDialog from '../../dispatch/components/CloseDeliveryDialog';
import RetryDialog from '../../dispatch/components/RetryDialog';
import CopyButton from '../../shared-parcels/components/CopyButton';
import EditParcelDialog from '../../shared-parcels/components/EditParcelDialog';
import StatusHistoryList from '../../shared-parcels/components/StatusHistoryList';
import StatusPill from '../../shared-parcels/components/StatusPill';
import { adminStatusVisual, isUnassigned } from '../../shared-parcels/components/statusVisuals';
import { saveBlob, trackingLink } from '../../shared-parcels/download';
import { PARCEL_TYPE_LABELS } from '../../shared-parcels/parcelDisplay';
import { useApiData } from '../../shared-parcels/useApiData';

type Tab = 'details' | 'history' | 'items' | 'notes';
const TABS: { id: Tab; label: string }[] = [
  { id: 'details', label: 'Details' },
  { id: 'history', label: 'History' },
  { id: 'items', label: 'Items' },
  { id: 'notes', label: 'Notes' },
];

type Dialog = 'assign' | 'reassign' | 'unassign' | 'retry' | 'close' | 'edit' | null;

function Block({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof User;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Icon className="size-4 text-slate-600" aria-hidden="true" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-slate-500">{label}</dt>
          <dd className="font-medium text-slate-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function telLink(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

function DetailsTab({ parcel }: { parcel: AdminParcelDetail }) {
  const address = parcel.dropoffAddress;
  const mapQuery = encodeURIComponent(`${address.addressLine1}, ${address.city}, Sri Lanka`);

  return (
    <div className="space-y-4">
      <Block icon={Package} title="Parcel Information">
        <Rows
          rows={[
            [
              'Tracking Number',
              <span key="tn" className="inline-flex items-center gap-1">
                #{parcel.trackingNumber}
                <CopyButton value={parcel.trackingNumber} label="Copy tracking number" />
              </span>,
            ],
            ['Merchant', parcel.merchantName ?? 'Customer booking'],
            ['Service Type', parcel.serviceType ?? 'Standard Delivery'],
            ['Parcel Type', PARCEL_TYPE_LABELS[parcel.parcelType]],
            ['Weight', `${parcel.weightKg} kg`],
            [
              'Items',
              `${parcel.itemCount} parcel${parcel.itemCount === 1 ? '' : 's'} • ${parcel.contentDescription ?? PARCEL_TYPE_LABELS[parcel.parcelType]}`,
            ],
          ]}
        />
      </Block>

      <Block icon={User} title="Recipient Information">
        <ul className="space-y-2.5 text-sm text-slate-800">
          <li className="flex items-center gap-3">
            <User className="size-4 text-slate-500" aria-hidden="true" />
            {parcel.recipientName}
          </li>
          <li className="flex items-center gap-3">
            <Phone className="size-4 text-slate-500" aria-hidden="true" />
            <a href={telLink(parcel.recipientPhone)} className="hover:underline">
              {parcel.recipientPhone}
            </a>
          </li>
        </ul>
      </Block>

      <Block icon={MapPin} title="Delivery Address">
        <div className="flex items-end justify-between gap-3">
          <address className="text-sm leading-6 text-slate-800 not-italic">
            {address.addressLine1}
            {address.addressLine2 && (
              <>
                <br />
                {address.addressLine2}
              </>
            )}
            <br />
            {address.city}
            {address.postalCode ? ` ${address.postalCode}` : ''}
            <br />
            {address.district}
          </address>
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${mapQuery}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm font-medium text-brand-700 hover:bg-brand-100"
          >
            <MapIcon className="size-4" aria-hidden="true" />
            View on Map
          </a>
        </div>
      </Block>

      <Block icon={Truck} title="Courier">
        {parcel.courier ? (
          <ul className="space-y-2.5 text-sm text-slate-800">
            <li className="flex items-center gap-3">
              <User className="size-4 text-slate-500" aria-hidden="true" />
              <span className="font-medium">{parcel.courier.name}</span>
            </li>
            {parcel.courier.phone && (
              <li className="flex items-center gap-3">
                <Phone className="size-4 text-slate-500" aria-hidden="true" />
                <a href={telLink(parcel.courier.phone)} className="hover:underline">
                  {parcel.courier.phone}
                </a>
              </li>
            )}
            {parcel.courier.vehicle && (
              <li className="flex items-center gap-3">
                <Truck className="size-4 text-slate-500" aria-hidden="true" />
                {parcel.courier.vehicle}
              </li>
            )}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">
            {['DELIVERED', 'FAILED'].includes(parcel.status)
              ? 'The delivery is finished.'
              : 'No courier is assigned yet.'}
          </p>
        )}
      </Block>

      <Block icon={FileText} title="Special Instructions">
        <p className="text-sm leading-6 text-slate-700">{parcel.deliveryInstructions || 'None.'}</p>
      </Block>
    </div>
  );
}

function NotesTab({ parcel, onAdded }: { parcel: AdminParcelDetail; onAdded: () => void }) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) {
      setError('Write a note first');
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await parcelsApi.addAdminNote(parcel.id, text.trim());
      setText('');
      onAdded();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={(event) => void add(event)} className="space-y-2" noValidate>
        <label htmlFor="parcel-note" className="text-sm font-medium text-slate-800">
          Add a note
        </label>
        <textarea
          id="parcel-note"
          rows={3}
          maxLength={1000}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError(undefined);
          }}
          placeholder="Visible to admins only, e.g. a call with the customer"
          className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm shadow-xs focus:border-brand-500 focus:ring-4 focus:ring-brand-100 focus:outline-none"
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end">
          <Button
            type="submit"
            size="sm"
            loading={saving}
            className="bg-brand-800 hover:bg-brand-900"
          >
            Add Note
          </Button>
        </div>
      </form>

      {parcel.notes.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500">No notes for this parcel yet.</p>
      ) : (
        <ul className="space-y-3">
          {[...parcel.notes].reverse().map((note) => (
            <li key={note.id} className="rounded-xl border border-slate-200 p-4 text-sm">
              <p className="whitespace-pre-line text-slate-800">{note.text}</p>
              <p className="mt-2 text-xs text-slate-500">
                {note.author} · {formatDateTime(note.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface MenuAction {
  label: string;
  onSelect: () => void;
}

/** The "More Actions" button and its menu. Closes on outside click and Escape. */
function MoreActions({ actions }: { actions: MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <Button
        variant="outline"
        size="lg"
        fullWidth
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        More Actions
        <ChevronDown className="size-4" aria-hidden="true" />
      </Button>
      {open && (
        <ul
          role="menu"
          className="absolute right-0 bottom-full z-20 mb-2 w-60 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg"
        >
          {actions.map((action) => (
            <li key={action.label} role="none">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  action.onSelect();
                }}
                className="block w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50"
              >
                {action.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PanelBody({
  parcel,
  onClose,
  onChanged,
}: {
  parcel: AdminParcelDetail;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>('details');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string }>();

  const canAssign = isUnassigned(parcel.status, parcel.dispatchState);
  const failedAttempt = parcel.status === 'FAILED_ATTEMPT';
  const editable = parcel.status === 'CREATED';
  const ref = { parcelId: parcel.id, trackingNumber: parcel.trackingNumber };

  function done(text: string) {
    setDialog(null);
    setMessage({ tone: 'success', text });
    onChanged();
  }

  async function receipt() {
    try {
      saveBlob(
        await parcelsApi.downloadAdminReceipt(parcel.id),
        `receipt-${parcel.trackingNumber}.pdf`,
      );
    } catch (err) {
      setMessage({ tone: 'error', text: getErrorMessage(err) });
    }
  }

  const actions: MenuAction[] = [];
  if (parcel.courier && !['DELIVERED', 'FAILED', 'FAILED_ATTEMPT'].includes(parcel.status)) {
    actions.push({ label: 'Reassign courier', onSelect: () => setDialog('reassign') });
  }
  if (parcel.courier && parcel.status === 'CREATED') {
    actions.push({ label: 'Unassign courier', onSelect: () => setDialog('unassign') });
  }
  if (failedAttempt) {
    actions.push({ label: 'Retry delivery', onSelect: () => setDialog('retry') });
    actions.push({ label: 'Close as failed', onSelect: () => setDialog('close') });
  }
  actions.push({ label: 'Download receipt (PDF)', onSelect: () => void receipt() });
  actions.push({
    label: 'Copy tracking link',
    onSelect: () => {
      void navigator.clipboard?.writeText(trackingLink(parcel.trackingNumber));
      setMessage({ tone: 'success', text: 'Tracking link copied.' });
    },
  });
  actions.push({
    label: 'Open public tracking page',
    onSelect: () =>
      window.open(
        generatePath(PATHS.trackResult, { trackingNumber: parcel.trackingNumber }),
        '_blank',
        'noopener',
      ),
  });

  // The main button does what the parcel needs next.
  let primary: { label: string; icon: typeof Truck; onClick?: () => void; hint?: string };
  if (canAssign) {
    primary = { label: 'Assign to Courier', icon: Truck, onClick: () => setDialog('assign') };
  } else if (failedAttempt) {
    primary = { label: 'Retry Delivery', icon: RotateCcw, onClick: () => setDialog('retry') };
  } else if (parcel.courier && parcel.status !== 'DELIVERED' && parcel.status !== 'FAILED') {
    primary = { label: 'Reassign Courier', icon: Truck, onClick: () => setDialog('reassign') };
  } else {
    primary = {
      label: 'Assign to Courier',
      icon: Truck,
      hint: 'Only parcels waiting for pickup can be assigned',
    };
  }
  const PrimaryIcon = primary.icon;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start gap-4 border-b border-slate-100 p-5">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-orange-50 text-orange-500">
          <Package className="size-7" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold break-all text-slate-900">#{parcel.trackingNumber}</h2>
            <StatusPill visual={adminStatusVisual(parcel.status, parcel.dispatchState)} />
          </div>
          <p className="mt-1 text-sm text-slate-500">Created {formatDateTime(parcel.createdAt)}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close parcel details"
          className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <X className="size-5" aria-hidden="true" />
        </button>
      </div>

      <div
        role="tablist"
        aria-label="Parcel sections"
        className="flex border-b border-slate-200 px-3"
      >
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`parcel-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`parcel-tabpanel-${item.id}`}
            onClick={() => setTab(item.id)}
            className={cn(
              'flex-1 border-b-2 px-2 py-3 text-sm font-medium',
              tab === item.id
                ? 'border-brand-700 text-brand-700'
                : 'border-transparent text-slate-600 hover:text-slate-900',
            )}
          >
            {item.label}
            {item.id === 'notes' && parcel.notes.length > 0 && (
              <span className="ml-1 rounded-md bg-slate-100 px-1.5 text-xs text-slate-600">
                {parcel.notes.length}
              </span>
            )}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`parcel-tabpanel-${tab}`}
        aria-labelledby={`parcel-tab-${tab}`}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
      >
        {message && (
          <Alert tone={message.tone === 'success' ? 'success' : 'error'}>{message.text}</Alert>
        )}
        {tab === 'details' && <DetailsTab parcel={parcel} />}
        {tab === 'history' && <StatusHistoryList history={parcel.history} />}
        {tab === 'items' && (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
            <li className="flex items-center justify-between gap-3 p-4">
              <span className="font-medium text-slate-900">
                {parcel.contentDescription ?? PARCEL_TYPE_LABELS[parcel.parcelType]}
              </span>
              <span className="text-slate-500">
                {parcel.itemCount} × {PARCEL_TYPE_LABELS[parcel.parcelType]} · {parcel.weightKg} kg
              </span>
            </li>
          </ul>
        )}
        {tab === 'notes' && <NotesTab parcel={parcel} onAdded={onChanged} />}
      </div>

      <div className="space-y-3 border-t border-slate-100 p-4">
        <Button
          size="lg"
          fullWidth
          className="bg-brand-800 hover:bg-brand-900"
          disabled={!primary.onClick}
          title={primary.hint}
          onClick={primary.onClick}
        >
          <PrimaryIcon className="size-5" aria-hidden="true" />
          {primary.label}
        </Button>
        <div className="grid grid-cols-2 gap-3">
          <Button
            variant="outline"
            size="lg"
            disabled={!editable}
            title={editable ? undefined : 'A parcel can only be edited before pickup'}
            onClick={() => setDialog('edit')}
          >
            <Pencil className="size-4" aria-hidden="true" />
            Edit Parcel
          </Button>
          <MoreActions actions={actions} />
        </div>
      </div>

      {dialog === 'assign' && (
        <AssignToCourierDialog
          parcels={[{ id: parcel.id, trackingNumber: parcel.trackingNumber }]}
          onClose={() => setDialog(null)}
          onAssigned={(courier) => done(`Assigned to ${courier.fullName}.`)}
        />
      )}
      {dialog === 'reassign' && parcel.courier && (
        <ReassignDialog
          parcelId={parcel.id}
          trackingNumber={parcel.trackingNumber}
          currentCourierId={parcel.courier.courierId}
          onClose={() => setDialog(null)}
          onReassigned={(courier) => done(`Reassigned to ${courier.fullName}.`)}
        />
      )}
      {dialog === 'unassign' && (
        <UnassignDialog
          parcelId={parcel.id}
          trackingNumber={parcel.trackingNumber}
          onClose={() => setDialog(null)}
          onUnassigned={() => done('The courier was unassigned.')}
        />
      )}
      {dialog === 'retry' && (
        <RetryDialog
          parcel={ref}
          onClose={() => setDialog(null)}
          onRetried={() => done('The delivery will be tried again. Assign a courier to it.')}
        />
      )}
      {dialog === 'close' && (
        <CloseDeliveryDialog
          parcel={ref}
          onClose={() => setDialog(null)}
          onClosed={() => done('The delivery was closed as failed.')}
        />
      )}
      {dialog === 'edit' && (
        <EditParcelDialog
          trackingNumber={parcel.trackingNumber}
          initial={{
            recipientName: parcel.recipientName,
            recipientPhone: parcel.recipientPhone,
            contentDescription: parcel.contentDescription ?? '',
            deliveryInstructions: parcel.deliveryInstructions ?? '',
          }}
          onSave={async (update) => {
            await parcelsApi.updateAdminParcel(parcel.id, update);
            setMessage({ tone: 'success', text: 'Parcel details saved.' });
            onChanged();
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/** Right-hand panel of the admin Parcels page (and the body of the parcel detail page). */
export default function AdminParcelPanel({
  parcelId,
  onClose,
  onChanged,
}: {
  parcelId: string;
  onClose: () => void;
  /** Something changed (assignment, status, details): the list behind may need refreshing. */
  onChanged?: () => void;
}) {
  const parcel = useApiData(parcelId, () => parcelsApi.getAdminParcel(parcelId));

  if (parcel.status === 'loading') return <LoadingState title="Loading parcel..." />;
  if (parcel.status === 'error' || !parcel.data) {
    return (
      <StateView
        icon={Package}
        title={parcel.status === 'error' ? 'Could not load the parcel' : 'Parcel not found'}
        message={parcel.status === 'error' ? parcel.message : undefined}
        actions={
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
        }
      />
    );
  }
  return (
    <PanelBody
      parcel={parcel.data}
      onClose={onClose}
      onChanged={() => {
        parcel.reload();
        onChanged?.();
      }}
    />
  );
}
