package com.swiftdrop.parcel.dto;

import java.util.UUID;

/**
 * The courier holding a parcel's open assignment, as the dispatch module reports it (admin parcel
 * details).
 *
 * @param courierId {@code couriers.courier_id}
 * @param phone     may be {@code null}
 * @param vehicle   vehicle type and registration, e.g. "Motorbike · WP BCD-1234"; may be {@code null}
 */
public record AssignedCourier(UUID courierId, String name, String phone, String vehicle) {
}
