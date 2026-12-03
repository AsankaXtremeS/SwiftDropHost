import { ArrowLeft, CircleCheck, Info, UserRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { generatePath, Link, useNavigate } from 'react-router';
import { adminBookingApi } from '../../../api/parcels';
import Alert from '../../../components/ui/Alert';
import Button from '../../../components/ui/Button';
import TextField from '../../../components/ui/TextField';
import { useForm } from '../../../hooks/useForm';
import { useSettings, useCompanyName } from '../../../hooks/useSettings';
import { PATHS } from '../../../routes/paths';
import type { BookingConfirmation, BookingRequest } from '../../../types/booking';
import { validateEmail } from '../../../utils/validation';
import {
  BOOKING_STEPS,
  initialAddressValues,
  initialParcelValues,
  toBookingRequest,
  validateAddressStep,
  validateParcelStep,
  type AddressValues,
  type ParcelValues,
} from '../../booking/bookingForm';
import AddressStep from '../../booking/components/AddressStep';
import ParcelStep from '../../booking/components/ParcelStep';
import ReviewStep from '../../booking/components/ReviewStep';
import Stepper from '../../booking/components/Stepper';

/**
 * Admin "Add Parcel": books a delivery for a registered customer (for example one who phoned in),
 * with the same steps, limits and fee as the customer's own Book a Delivery screen.
 */
export default function AddParcelPage() {
  const companyName = useCompanyName();
  const navigate = useNavigate();
  const { settings } = useSettings();
  const [step, setStep] = useState(1);
  const [customerEmail, setCustomerEmail] = useState('');
  const [emailError, setEmailError] = useState<string>();
  const [booked, setBooked] = useState<BookingConfirmation | null>(null);
  const [addressValues, setAddressValues] = useState<AddressValues | null>(null);
  const [parcelValues, setParcelValues] = useState<ParcelValues | null>(null);

  const addressForm = useForm<AddressValues>(initialAddressValues(), validateAddressStep);
  const limits = {
    maxWeightKg: Number(settings?.maxParcelWeightKg ?? 50),
    maxSideCm: Number(settings?.maxParcelDimensionCm ?? 120),
  };
  const parcelForm = useForm<ParcelValues>(
    initialParcelValues(settings?.defaultParcelType ?? 'PARCEL'),
    (values) => validateParcelStep(values, limits),
  );

  const email = customerEmail.trim().toLowerCase();
  // One API object per email, so the review step only fetches the estimate again when it changes.
  const api = useMemo(() => adminBookingApi(email), [email]);
  const bookingRequest: BookingRequest | null = useMemo(
    () => (addressValues && parcelValues ? toBookingRequest(addressValues, parcelValues) : null),
    [addressValues, parcelValues],
  );

  if (booked) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 rounded-xl border border-slate-200 bg-white p-8 text-center shadow-xs">
        <CircleCheck className="mx-auto size-12 text-brand-500" aria-hidden="true" />
        <h1 className="text-2xl font-bold text-slate-900">Parcel added</h1>
        <p className="text-slate-600">
          Booked for <span className="font-medium text-slate-900">{email}</span>. The tracking
          number is
        </p>
        <p className="font-mono text-2xl font-semibold text-slate-900">{booked.trackingNumber}</p>
        <p className="text-sm text-slate-500">
          Total: {booked.currency} {booked.totalFee.toFixed(2)}
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Button variant="outline" onClick={() => navigate(PATHS.adminParcels)}>
            Back to Parcels
          </Button>
          <Button
            className="bg-brand-800 hover:bg-brand-900"
            onClick={() =>
              navigate(generatePath(PATHS.adminParcelDetail, { parcelId: booked.parcelId }))
            }
          >
            View parcel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <Link
          to={PATHS.adminParcels}
          className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to Parcels
        </Link>
        <h1 className="text-3xl font-bold text-slate-900">Add Parcel</h1>
        <p className="mt-1 text-slate-600">
          Book a delivery for a registered customer, for example one who phoned in.
        </p>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="mb-4 flex items-center gap-2 font-semibold text-slate-900">
          <UserRound className="size-4 text-brand-600" aria-hidden="true" />
          Customer
        </h2>
        <div className="max-w-md">
          <TextField
            label="Customer email"
            type="email"
            autoComplete="off"
            value={customerEmail}
            onChange={(event) => {
              setCustomerEmail(event.target.value);
              setEmailError(undefined);
            }}
            error={emailError}
            hint="The parcel is added to this customer's account and shows in their My Deliveries."
            placeholder="customer@example.com"
          />
        </div>
      </section>

      <Stepper steps={BOOKING_STEPS} current={step} />

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          {step === 1 && (
            <AddressStep
              form={addressForm}
              onContinue={(values) => {
                const problem = validateEmail(customerEmail);
                setEmailError(problem);
                if (problem) return;
                setAddressValues(values);
                setStep(2);
              }}
              onCancel={() => navigate(PATHS.adminParcels)}
            />
          )}

          {step === 2 && (
            <ParcelStep
              form={parcelForm}
              limits={limits}
              onBack={() => setStep(1)}
              onContinue={(values) => {
                setParcelValues(values);
                setStep(3);
              }}
            />
          )}

          {step === 3 && bookingRequest && (
            <ReviewStep
              booking={bookingRequest}
              api={api}
              onBack={() => setStep(2)}
              onBooked={setBooked}
            />
          )}

          {step === 3 && !bookingRequest && (
            <Alert tone="error">Something went wrong. Please start again.</Alert>
          )}
        </div>

        <aside className="h-fit rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="mb-3 flex items-center gap-2 font-semibold text-slate-900">
            <Info className="size-4 text-brand-500" aria-hidden="true" />
            Before you book
          </h2>
          <ul className="list-disc space-y-2 pl-5 text-sm text-slate-600">
            <li>The customer must already have an active {companyName} account.</li>
            <li>Read the addresses back to the customer to check them.</li>
            <li>The fee is calculated again when you confirm.</li>
            <li>Give the customer the tracking number after booking.</li>
          </ul>
        </aside>
      </div>
    </div>
  );
}
