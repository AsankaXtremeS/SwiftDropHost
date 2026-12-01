import { useState, type FormEvent } from 'react';
import { getErrorMessage } from '../../../api/errors';
import Alert from '../../../components/ui/Alert';
import Button from '../../../components/ui/Button';
import TextAreaField from '../../../components/ui/TextAreaField';
import TextField from '../../../components/ui/TextField';
import type { ParcelUpdate } from '../../../types/parcel';
import { validatePersonName } from '../../../utils/validation';
import Modal from '../../shared-dispatch/components/Modal';

/** Same rule as the backend (UpdateParcelRequest). */
const PHONE_PATTERN = /^\+?[0-9 ()-]{7,25}$/;

interface EditParcelDialogProps {
  trackingNumber: string;
  initial: ParcelUpdate;
  /** Saves the change; throw to show the error in the dialog. */
  onSave: (update: ParcelUpdate) => Promise<void>;
  onClose: () => void;
}

/**
 * Edit a parcel before pickup: the recipient's contact details, the contents and the delivery
 * instructions. Addresses, weight and size decide the fee, so they can't change here.
 */
export default function EditParcelDialog({
  trackingNumber,
  initial,
  onSave,
  onClose,
}: EditParcelDialogProps) {
  const [values, setValues] = useState<ParcelUpdate>(initial);
  const [errors, setErrors] = useState<Partial<Record<keyof ParcelUpdate, string>>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  function set<K extends keyof ParcelUpdate>(field: K, value: ParcelUpdate[K]) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const found = {
      recipientName: validatePersonName(values.recipientName, 'Recipient name'),
      recipientPhone: PHONE_PATTERN.test(values.recipientPhone.trim())
        ? undefined
        : 'Enter a valid phone number',
      contentDescription:
        (values.contentDescription ?? '').length > 500 ? 'Use 500 characters or fewer' : undefined,
      deliveryInstructions:
        (values.deliveryInstructions ?? '').length > 500
          ? 'Use 500 characters or fewer'
          : undefined,
    };
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;

    setSaving(true);
    setSaveError(undefined);
    try {
      await onSave({
        recipientName: values.recipientName.trim(),
        recipientPhone: values.recipientPhone.trim(),
        contentDescription: values.contentDescription?.trim() ?? '',
        deliveryInstructions: values.deliveryInstructions?.trim() ?? '',
      });
      onClose();
    } catch (err) {
      setSaveError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={`Edit #${trackingNumber}`}
      description="You can change these details until the courier picks the parcel up."
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            className="bg-brand-800 hover:bg-brand-900"
            onClick={() => void submit()}
            loading={saving}
          >
            Save Changes
          </Button>
        </>
      }
    >
      <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        {saveError && <Alert tone="error">{saveError}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Recipient name"
            value={values.recipientName}
            onChange={(event) => set('recipientName', event.target.value)}
            error={errors.recipientName}
            maxLength={120}
          />
          <TextField
            label="Recipient phone"
            type="tel"
            value={values.recipientPhone}
            onChange={(event) => set('recipientPhone', event.target.value)}
            error={errors.recipientPhone}
            maxLength={25}
          />
        </div>
        <TextField
          label="Item description"
          optional
          value={values.contentDescription ?? ''}
          onChange={(event) => set('contentDescription', event.target.value)}
          error={errors.contentDescription}
          maxLength={500}
        />
        <TextAreaField
          label="Special instructions"
          optional
          value={values.deliveryInstructions ?? ''}
          onChange={(event) => set('deliveryInstructions', event.target.value)}
          error={errors.deliveryInstructions}
          maxLength={500}
        />
        <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}
