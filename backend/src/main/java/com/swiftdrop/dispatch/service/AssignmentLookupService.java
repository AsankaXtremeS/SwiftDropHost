package com.swiftdrop.dispatch.service;

import com.swiftdrop.dispatch.api.DispatchApi;
import com.swiftdrop.dispatch.model.Courier;
import com.swiftdrop.dispatch.repository.CourierRepository;
import com.swiftdrop.dispatch.repository.DeliveryAssignmentRepository;
import com.swiftdrop.dispatch.repository.OpenAssignmentCourier;
import com.swiftdrop.parcel.dto.AssignedCourier;
import com.swiftdrop.parcel.service.DispatchStateLookup;
import com.swiftdrop.user.api.UserApi;
import com.swiftdrop.user.api.UserSummary;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Answers the questions other modules ask about assignments: the parcel module's
 * {@link DispatchStateLookup} (Assigned / Unassigned tabs) and the {@link DispatchApi} (courier ownership).
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class AssignmentLookupService implements DispatchStateLookup, DispatchApi {

    private final DeliveryAssignmentRepository assignments;
    private final CourierRepository couriers;
    private final UserApi userApi;

    @Override
    public Set<UUID> parcelsWithOpenAssignment() {
        return Set.copyOf(assignments.findOpenParcelIds());
    }

    @Override
    public Optional<AssignedCourier> currentCourier(UUID parcelId) {
        return assignments.findOpenCouriersByParcelIds(Set.of(parcelId)).stream()
                .findFirst()
                .map(OpenAssignmentCourier::courierUserId)
                .flatMap(courierUserId -> couriers.findByUserId(courierUserId).map(courier -> {
                    UserSummary user = userApi.findUser(courierUserId).orElse(null);
                    String vehicle = courier.getVehicleType() + " · " + courier.getVehicleRegistration();
                    return new AssignedCourier(courier.getId(), user == null ? "Courier" : user.fullName(),
                            user == null ? null : user.phone(), vehicle);
                }));
    }

    @Override
    public Optional<UUID> findCourierId(UUID courierUserId) {
        return couriers.findByUserId(courierUserId).map(Courier::getId);
    }

    @Override
    public boolean isAssignedTo(UUID parcelId, UUID courierUserId) {
        return assignments.existsByParcelIdAndCourier_UserIdAndEndedAtIsNull(parcelId, courierUserId);
    }

    @Override
    public List<UUID> openParcelIds(UUID courierUserId) {
        return assignments.findOpenParcelIdsByCourierUserId(courierUserId);
    }
}
