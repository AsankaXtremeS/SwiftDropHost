package com.swiftdrop.parcel.dto;

/**
 * What may change on a parcel before pickup: the recipient's contact details, the contents and the
 * delivery instructions. Addresses, weight and size decide the fee, so they can't change.
 *
 * @param contentDescription   blank or {@code null} clears it
 * @param deliveryInstructions blank or {@code null} clears it
 */
public record ParcelDetailsUpdate(
        String recipientName,
        String recipientPhone,
        String contentDescription,
        String deliveryInstructions) {
}
