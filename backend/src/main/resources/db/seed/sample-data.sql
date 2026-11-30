-- =====================================================================================
-- SwiftDrop sample data for a hosted (prod-profile) database.
--
-- Adds demo zones, a pricing rule, customers, a merchant, couriers, and parcels in every status
-- (with history, courier assignments, proofs, failures and in-app notifications).
--
-- Run by SampleDataSeeder on backend startup when SWIFTDROP_SEED_SAMPLE_DATA=true (one transaction,
-- so a failure leaves the database unchanged). Safe to run more than once: it does nothing if the
-- demo customer already exists, or if the admin account (created from ADMIN_EMAIL / ADMIN_PASSWORD)
-- does not exist yet.
--
-- Every demo account signs in with the password:  Demo@2026!
--   customers  nimal.perera@swiftdrop.demo, kavindi.silva@swiftdrop.demo, ruwan.fernando@swiftdrop.demo
--   merchant   orders@ceylonteahouse.demo
--   couriers   kasun.courier@swiftdrop.demo, dilshan.courier@swiftdrop.demo, tharindu.courier@swiftdrop.demo
--
-- Or by hand on the server (from /opt/swiftdrop):
--   docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < sample-data.sql
-- =====================================================================================

-- bcrypt hashes for the demo password ($2a$, accepted by Spring's BCryptPasswordEncoder).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -------------------------------------------------------------------------------------
-- Helper: one parcel with addresses, status history, assignment, proof / failure, notification.
-- -------------------------------------------------------------------------------------
CREATE FUNCTION pg_temp.seed_parcel(
    p_tracking      TEXT,
    p_customer      UUID,
    p_merchant      UUID,
    p_ext_ref       TEXT,
    p_from_name     TEXT, p_from_phone TEXT, p_from_line TEXT, p_from_city TEXT, p_from_district TEXT, p_from_postal TEXT,
    p_to_name       TEXT, p_to_phone   TEXT, p_to_line   TEXT, p_to_city   TEXT, p_to_district   TEXT, p_to_postal   TEXT,
    p_weight        NUMERIC,
    p_type          TEXT,
    p_description   TEXT,
    p_fee           NUMERIC,
    p_final_status  TEXT,
    p_courier       UUID,      -- couriers.courier_id, NULL = not assigned yet
    p_admin         UUID,
    p_hours_ago     INT,
    p_rule          UUID
) RETURNS UUID LANGUAGE plpgsql AS $fn$
DECLARE
    v_pickup   UUID;
    v_dropoff  UUID;
    v_parcel   UUID;
    v_path     TEXT[];
    v_prev     TEXT := NULL;
    v_status   TEXT;
    v_at       TIMESTAMPTZ;
    v_start    TIMESTAMPTZ := now() - make_interval(hours => p_hours_ago);
    v_hist     UUID;
    v_courier_user UUID;
    v_step     INT := 0;
BEGIN
    v_path := CASE p_final_status
        WHEN 'CREATED'          THEN ARRAY['CREATED']
        WHEN 'PICKED_UP'        THEN ARRAY['CREATED','PICKED_UP']
        WHEN 'IN_TRANSIT'       THEN ARRAY['CREATED','PICKED_UP','IN_TRANSIT']
        WHEN 'OUT_FOR_DELIVERY' THEN ARRAY['CREATED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY']
        WHEN 'DELIVERED'        THEN ARRAY['CREATED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED']
        WHEN 'FAILED_ATTEMPT'   THEN ARRAY['CREATED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','FAILED_ATTEMPT']
        WHEN 'FAILED'           THEN ARRAY['CREATED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','FAILED_ATTEMPT','FAILED']
    END;
    IF v_path IS NULL THEN
        RAISE EXCEPTION 'Unknown status %', p_final_status;
    END IF;

    SELECT user_id INTO v_courier_user FROM couriers WHERE courier_id = p_courier;

    INSERT INTO addresses (contact_name, contact_phone, address_line1, city, district, postal_code, zone_id, created_at)
    VALUES (p_from_name, p_from_phone, p_from_line, p_from_city, p_from_district, p_from_postal,
            (SELECT z.zone_id FROM zone_coverage_areas c JOIN delivery_zones z ON z.zone_id = c.zone_id
              WHERE c.city = p_from_city AND c.district = p_from_district
                AND (c.postal_code IS NULL OR c.postal_code = p_from_postal) LIMIT 1),
            v_start)
    RETURNING address_id INTO v_pickup;

    INSERT INTO addresses (contact_name, contact_phone, address_line1, city, district, postal_code, zone_id, created_at)
    VALUES (p_to_name, p_to_phone, p_to_line, p_to_city, p_to_district, p_to_postal,
            (SELECT z.zone_id FROM zone_coverage_areas c JOIN delivery_zones z ON z.zone_id = c.zone_id
              WHERE c.city = p_to_city AND c.district = p_to_district
                AND (c.postal_code IS NULL OR c.postal_code = p_to_postal) LIMIT 1),
            v_start)
    RETURNING address_id INTO v_dropoff;

    INSERT INTO parcels (tracking_number, customer_user_id, merchant_id, external_order_reference,
                         pickup_address_id, dropoff_address_id, weight_kg, parcel_type, content_description,
                         current_status_code, pricing_rule_id, quoted_fee, created_at, updated_at)
    VALUES (p_tracking, p_customer, p_merchant, p_ext_ref, v_pickup, v_dropoff, p_weight, p_type, p_description,
            p_final_status, p_rule, p_fee, v_start, v_start)
    RETURNING parcel_id INTO v_parcel;

    FOREACH v_status IN ARRAY v_path LOOP
        v_at := v_start + make_interval(hours => v_step * 3);
        INSERT INTO parcel_status_history (parcel_id, previous_status_code, status_code, changed_by_user_id,
                                           note, failure_reason, recipient_name, changed_at)
        VALUES (v_parcel, v_prev, v_status,
                CASE WHEN v_status = 'CREATED' THEN p_customer
                     WHEN v_status = 'FAILED'  THEN p_admin
                     ELSE v_courier_user END,
                CASE v_status
                    WHEN 'CREATED'          THEN 'Delivery booked'
                    WHEN 'PICKED_UP'        THEN 'Collected from sender'
                    WHEN 'IN_TRANSIT'       THEN 'At the sorting hub'
                    WHEN 'OUT_FOR_DELIVERY' THEN 'With the courier for delivery'
                    WHEN 'DELIVERED'        THEN 'Delivered'
                    WHEN 'FAILED_ATTEMPT'   THEN 'Nobody at the address'
                    WHEN 'FAILED'           THEN 'Closed by dispatcher after failed attempt'
                END,
                CASE WHEN v_status IN ('FAILED_ATTEMPT','FAILED') THEN 'Recipient unavailable' END,
                CASE WHEN v_status = 'DELIVERED' THEN p_to_name END,
                v_at)
        RETURNING status_history_id INTO v_hist;

        IF v_status = 'DELIVERED' THEN
            INSERT INTO delivery_proofs (proof_id, parcel_id, status_history_id, courier_user_id, recipient_name, captured_at)
            VALUES (gen_random_uuid(), v_parcel, v_hist, v_courier_user, p_to_name, v_at);
        ELSIF v_status = 'FAILED_ATTEMPT' THEN
            INSERT INTO delivery_failures (parcel_id, status_history_id, courier_user_id, reason_code, note, recorded_at)
            VALUES (v_parcel, v_hist, v_courier_user, 'RECIPIENT_UNAVAILABLE', 'Called twice, no answer', v_at);
        END IF;

        v_prev := v_status;
        v_step := v_step + 1;
    END LOOP;

    UPDATE parcels SET updated_at = v_at WHERE parcel_id = v_parcel;

    IF p_courier IS NOT NULL THEN
        INSERT INTO delivery_assignments (parcel_id, courier_id, assigned_by_user_id, assignment_status, assigned_at, ended_at)
        VALUES (v_parcel, p_courier, p_admin,
                CASE WHEN p_final_status = 'CREATED' THEN 'ASSIGNED'
                     WHEN p_final_status = 'DELIVERED' THEN 'COMPLETED'
                     WHEN p_final_status IN ('FAILED_ATTEMPT','FAILED') THEN 'FAILED'
                     ELSE 'IN_PROGRESS' END,
                v_start + interval '30 minutes',
                CASE WHEN p_final_status IN ('DELIVERED','FAILED_ATTEMPT','FAILED') THEN v_at END);
    END IF;

    IF p_customer IS NOT NULL THEN
        INSERT INTO notifications (user_id, parcel_id, status_history_id, channel, recipient, subject, message,
                                   delivery_status, created_at, sent_at, is_read)
        SELECT p_customer, v_parcel, v_hist, 'IN_APP', u.email,
               'Parcel ' || p_tracking || ' update',
               'Your parcel ' || p_tracking || ' is now ' || replace(lower(p_final_status), '_', ' ') || '.',
               'SENT', v_at, v_at, p_final_status = 'DELIVERED'
          FROM users u WHERE u.user_id = p_customer;
    END IF;

    RETURN v_parcel;
END
$fn$;

DO $seed$
DECLARE
    v_admin    UUID;
    v_hash     TEXT := crypt('Demo@2026!', gen_salt('bf', 10));
    v_rule     UUID;
    c_nimal    UUID;
    c_kavindi  UUID;
    c_ruwan    UUID;
    m_user     UUID;
    m_tea      UUID;
    u_kasun    UUID;
    u_dilshan  UUID;
    u_tharindu UUID;
    k_kasun    UUID;
    k_dilshan  UUID;
    k_tharindu UUID;
BEGIN
    IF EXISTS (SELECT 1 FROM users WHERE LOWER(email) = 'nimal.perera@swiftdrop.demo') THEN
        RAISE NOTICE 'Sample data already present: nothing to do.';
        RETURN;
    END IF;

    SELECT user_id INTO v_admin FROM users WHERE role = 'DISPATCHER_ADMIN';
    IF v_admin IS NULL THEN
        RAISE NOTICE 'No admin account yet: sample data skipped (it is added on the next startup).';
        RETURN;
    END IF;

    -- ---------- Zones and coverage (skips zones that already exist by name) ----------
    INSERT INTO delivery_zones (zone_name, description, is_active) VALUES
        ('Colombo 01',      'Fort and the business district',              TRUE),
        ('Colombo 02-07',   'Central Colombo',                             TRUE),
        ('Colombo Suburbs', 'Dehiwala, Mount Lavinia, Kotte and Nugegoda', TRUE),
        ('Gampaha',         'Gampaha district including Negombo',          TRUE),
        ('Kandy',           'Kandy and nearby towns',                      TRUE),
        ('Galle',           'Galle and the southern coast',                TRUE),
        ('Kurunegala',      'North Western Province hub',                  TRUE),
        ('Matara',          'Not served yet',                              FALSE)
    ON CONFLICT (zone_name) DO NOTHING;

    INSERT INTO zone_coverage_areas (zone_id, district, city, postal_code)
    SELECT z.zone_id, v.district, v.city, v.postal_code
      FROM (VALUES
            ('Colombo 01',      'Colombo',    'Colombo',       '00100'),
            ('Colombo 02-07',   'Colombo',    'Colombo',       '00200'),
            ('Colombo 02-07',   'Colombo',    'Colombo',       '00300'),
            ('Colombo 02-07',   'Colombo',    'Colombo',       '00400'),
            ('Colombo 02-07',   'Colombo',    'Colombo',       '00500'),
            ('Colombo 02-07',   'Colombo',    'Colombo',       '00600'),
            ('Colombo 02-07',   'Colombo',    'Colombo',       '00700'),
            ('Colombo Suburbs', 'Colombo',    'Dehiwala',      NULL),
            ('Colombo Suburbs', 'Colombo',    'Mount Lavinia', NULL),
            ('Colombo Suburbs', 'Colombo',    'Kotte',         NULL),
            ('Colombo Suburbs', 'Colombo',    'Nugegoda',      NULL),
            ('Colombo Suburbs', 'Colombo',    'Maharagama',    NULL),
            ('Gampaha',         'Gampaha',    'Gampaha',       NULL),
            ('Gampaha',         'Gampaha',    'Negombo',       NULL),
            ('Gampaha',         'Gampaha',    'Ja-Ela',        NULL),
            ('Kandy',           'Kandy',      'Kandy',         NULL),
            ('Kandy',           'Kandy',      'Peradeniya',    NULL),
            ('Kandy',           'Kandy',      'Katugastota',   NULL),
            ('Galle',           'Galle',      'Galle',         NULL),
            ('Galle',           'Galle',      'Hikkaduwa',     NULL),
            ('Galle',           'Galle',      'Unawatuna',     NULL),
            ('Kurunegala',      'Kurunegala', 'Kurunegala',    NULL),
            ('Matara',          'Matara',     'Matara',        NULL)
           ) AS v(zone_name, district, city, postal_code)
      JOIN delivery_zones z ON z.zone_name = v.zone_name
     WHERE NOT EXISTS (SELECT 1 FROM zone_coverage_areas c WHERE c.zone_id = z.zone_id);

    -- ---------- Pricing ----------
    INSERT INTO pricing_rules (rule_name, base_fee, included_weight_kg, additional_fee_per_kg, max_volume_cm3,
                               oversize_fee, effective_from, created_by_user_id)
    VALUES ('Standard delivery', 350.00, 1.000, 120.00, 60000, 500.00, now() - interval '30 days', v_admin)
    RETURNING pricing_rule_id INTO v_rule;

    INSERT INTO zone_pricing_adjustments (pricing_rule_id, pickup_zone_id, delivery_zone_id, adjustment_type, adjustment_value)
    SELECT v_rule, p.zone_id, d.zone_id, a.kind, a.value
      FROM (VALUES
            ('Colombo 02-07', 'Kandy',      'FLAT',       250.00),
            ('Colombo 02-07', 'Galle',      'FLAT',       200.00),
            ('Colombo 02-07', 'Kurunegala', 'FLAT',       220.00),
            ('Colombo 01',    'Gampaha',    'PERCENTAGE',  15.00)
           ) AS a(pickup, dropoff, kind, value)
      JOIN delivery_zones p ON p.zone_name = a.pickup
      JOIN delivery_zones d ON d.zone_name = a.dropoff;

    -- ---------- Customers ----------
    INSERT INTO users (full_name, email, phone, password_hash, role, account_status, email_verified_at, created_at)
    VALUES ('Nimal Perera', 'nimal.perera@swiftdrop.demo', '+94771234501', v_hash, 'CUSTOMER', 'ACTIVE', now(), now() - interval '20 days')
    RETURNING user_id INTO c_nimal;
    INSERT INTO users (full_name, email, phone, password_hash, role, account_status, email_verified_at, created_at)
    VALUES ('Kavindi Silva', 'kavindi.silva@swiftdrop.demo', '+94771234502', v_hash, 'CUSTOMER', 'ACTIVE', now(), now() - interval '15 days')
    RETURNING user_id INTO c_kavindi;
    INSERT INTO users (full_name, email, phone, password_hash, role, account_status, email_verified_at, created_at)
    VALUES ('Ruwan Fernando', 'ruwan.fernando@swiftdrop.demo', '+94771234503', v_hash, 'CUSTOMER', 'ACTIVE', now(), now() - interval '10 days')
    RETURNING user_id INTO c_ruwan;

    INSERT INTO notification_preferences (user_id) VALUES (c_nimal), (c_kavindi), (c_ruwan);

    -- ---------- Merchant (approved) ----------
    INSERT INTO users (full_name, email, phone, password_hash, role, account_status, email_verified_at, created_at)
    VALUES ('Shanika Jayawardena', 'orders@ceylonteahouse.demo', '+94112345678', v_hash, 'MERCHANT', 'ACTIVE', now(), now() - interval '25 days')
    RETURNING user_id INTO m_user;

    INSERT INTO merchants (business_name, registration_no, contact_email, contact_phone, business_address,
                           approval_status, registered_by_user_id, reviewed_by_user_id, reviewed_at, created_at)
    VALUES ('Ceylon Tea House (Demo)', 'PV-DEMO-00421', 'orders@ceylonteahouse.demo', '+94112345678',
            '45 Galle Road, Colombo 03', 'APPROVED', m_user, v_admin, now() - interval '24 days', now() - interval '25 days')
    RETURNING merchant_id INTO m_tea;

    -- ---------- Couriers ----------
    INSERT INTO users (full_name, email, phone, password_hash, role, account_status, email_verified_at, created_at)
    VALUES ('Kasun Bandara', 'kasun.courier@swiftdrop.demo', '+94761234511', v_hash, 'COURIER', 'ACTIVE', now(), now() - interval '28 days')
    RETURNING user_id INTO u_kasun;
    INSERT INTO users (full_name, email, phone, password_hash, role, account_status, email_verified_at, created_at)
    VALUES ('Dilshan Wickramasinghe', 'dilshan.courier@swiftdrop.demo', '+94761234512', v_hash, 'COURIER', 'ACTIVE', now(), now() - interval '28 days')
    RETURNING user_id INTO u_dilshan;
    INSERT INTO users (full_name, email, phone, password_hash, role, account_status, email_verified_at, created_at)
    VALUES ('Tharindu Rajapaksha', 'tharindu.courier@swiftdrop.demo', '+94761234513', v_hash, 'COURIER', 'ACTIVE', now(), now() - interval '14 days')
    RETURNING user_id INTO u_tharindu;

    INSERT INTO couriers (user_id, vehicle_type, vehicle_registration, availability_status)
    VALUES (u_kasun, 'Motorbike', 'WP BKA-4521', 'ONLINE') RETURNING courier_id INTO k_kasun;
    INSERT INTO couriers (user_id, vehicle_type, vehicle_registration, availability_status)
    VALUES (u_dilshan, 'Van', 'WP PH-7782', 'ONLINE') RETURNING courier_id INTO k_dilshan;
    INSERT INTO couriers (user_id, vehicle_type, vehicle_registration, availability_status)
    VALUES (u_tharindu, 'Three-wheeler', 'CP AAB-3390', 'OFFLINE') RETURNING courier_id INTO k_tharindu;

    INSERT INTO courier_service_areas (courier_id, zone_id)
    SELECT k_kasun, zone_id FROM delivery_zones WHERE zone_name IN ('Colombo 01', 'Colombo 02-07', 'Colombo Suburbs')
    UNION ALL
    SELECT k_dilshan, zone_id FROM delivery_zones WHERE zone_name IN ('Colombo 02-07', 'Gampaha', 'Kandy', 'Galle')
    UNION ALL
    SELECT k_tharindu, zone_id FROM delivery_zones WHERE zone_name IN ('Kandy', 'Kurunegala');

    -- ---------- Parcels ----------
    -- tracking, customer, merchant, ext ref,
    --   pickup (name, phone, line, city, district, postal), dropoff (same),
    --   weight, type, description, fee, status, courier, admin, hours ago, rule
    PERFORM pg_temp.seed_parcel('SDA3K9P2XQ7MTR', c_nimal, NULL, NULL,
        'Nimal Perera', '+94771234501', '12 Flower Road', 'Colombo', 'Colombo', '00700',
        'Anoma Perera', '+94772223301', '88 Peradeniya Road', 'Kandy', 'Kandy', NULL,
        2.400, 'PARCEL', 'Books and stationery', 768.00, 'DELIVERED', k_dilshan, v_admin, 120, v_rule);

    PERFORM pg_temp.seed_parcel('SDB4M2Z8RW6NHC', c_nimal, NULL, NULL,
        'Nimal Perera', '+94771234501', '12 Flower Road', 'Colombo', 'Colombo', '00700',
        'Sajith Gunawardena', '+94772223302', '5 Lighthouse Street', 'Galle', 'Galle', NULL,
        0.500, 'DOCUMENT', 'Signed contract', 550.00, 'OUT_FOR_DELIVERY', k_dilshan, v_admin, 14, v_rule);

    PERFORM pg_temp.seed_parcel('SDC7T5Q3VJ9PKE', c_nimal, NULL, NULL,
        'Nimal Perera', '+94771234501', '12 Flower Road', 'Colombo', 'Colombo', '00700',
        'Chamari Dissanayake', '+94772223303', '21 Station Road', 'Nugegoda', 'Colombo', NULL,
        1.200, 'ELECTRONICS', 'Bluetooth speaker', 374.00, 'CREATED', NULL, v_admin, 2, v_rule);

    PERFORM pg_temp.seed_parcel('SDD2X8N4FY6GWA', c_kavindi, NULL, NULL,
        'Kavindi Silva', '+94771234502', '34 Hospital Road', 'Dehiwala', 'Colombo', NULL,
        'Mahesh Silva', '+94772223304', '9 Lake Drive', 'Kurunegala', 'Kurunegala', NULL,
        3.800, 'FRAGILE', 'Glass vase', 686.00, 'IN_TRANSIT', k_tharindu, v_admin, 20, v_rule);

    PERFORM pg_temp.seed_parcel('SDE9H3R7KM2ZTS', c_kavindi, NULL, NULL,
        'Kavindi Silva', '+94771234502', '34 Hospital Road', 'Dehiwala', 'Colombo', NULL,
        'Ishara Kumari', '+94772223305', '17 Main Street', 'Negombo', 'Gampaha', NULL,
        1.000, 'PERISHABLE', 'Homemade cake', 350.00, 'FAILED_ATTEMPT', k_dilshan, v_admin, 30, v_rule);

    PERFORM pg_temp.seed_parcel('SDF6W4P8QC3XNB', c_ruwan, NULL, NULL,
        'Ruwan Fernando', '+94771234503', '3 Temple Lane', 'Kandy', 'Kandy', NULL,
        'Priyantha Fernando', '+94772223306', '101 Baseline Road', 'Colombo', 'Colombo', '00500',
        5.000, 'PARCEL', 'Clothing', 830.00, 'DELIVERED', k_dilshan, v_admin, 200, v_rule);

    PERFORM pg_temp.seed_parcel('SDG8V2T6JR4MHD', c_ruwan, NULL, NULL,
        'Ruwan Fernando', '+94771234503', '3 Temple Lane', 'Kandy', 'Kandy', NULL,
        'Lakmal Herath', '+94772223307', '6 Hill Street', 'Peradeniya', 'Kandy', NULL,
        0.800, 'DOCUMENT', 'University forms', 350.00, 'FAILED', k_tharindu, v_admin, 96, v_rule);

    -- Merchant orders (no customer account)
    PERFORM pg_temp.seed_parcel('SDH5Y9K3WN7QFE', NULL, m_tea, 'CTH-10021',
        'Ceylon Tea House', '+94112345678', '45 Galle Road', 'Colombo', 'Colombo', '00300',
        'Dinusha Rathnayake', '+94772223308', '14 Old Kottawa Road', 'Maharagama', 'Colombo', NULL,
        1.500, 'PARCEL', 'Tea gift box x3', 410.00, 'PICKED_UP', k_kasun, v_admin, 5, v_rule);

    PERFORM pg_temp.seed_parcel('SDJ3Z7M5PX2VRC', NULL, m_tea, 'CTH-10022',
        'Ceylon Tea House', '+94112345678', '45 Galle Road', 'Colombo', 'Colombo', '00300',
        'Hasini Abeysekara', '+94772223309', '2 York Street', 'Colombo', 'Colombo', '00100',
        0.600, 'PARCEL', 'Green tea 500g', 350.00, 'DELIVERED', k_kasun, v_admin, 48, v_rule);

    PERFORM pg_temp.seed_parcel('SDK4R8H6TQ9WNA', NULL, m_tea, 'CTH-10023',
        'Ceylon Tea House', '+94112345678', '45 Galle Road', 'Colombo', 'Colombo', '00300',
        'Roshan Senanayake', '+94772223310', '77 Kandy Road', 'Ja-Ela', 'Gampaha', NULL,
        2.000, 'PARCEL', 'Tea sampler pack', 545.00, 'CREATED', k_kasun, v_admin, 1, v_rule);

    RAISE NOTICE 'Sample data added: 3 customers, 1 merchant, 3 couriers, 10 parcels.';
END
$seed$;
