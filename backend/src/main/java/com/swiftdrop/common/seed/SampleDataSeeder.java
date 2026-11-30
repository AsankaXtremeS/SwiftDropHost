package com.swiftdrop.common.seed;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Adds the demo data in {@code db/seed/sample-data.sql} (zones, pricing, demo accounts and parcels)
 * when {@code swiftdrop.seed.sample-data} is true. The script checks for itself whether the data is
 * already there, so it runs on every startup but only changes the database once. It runs in one
 * transaction: if it fails, nothing is added, the error is logged and startup continues.
 */
@Slf4j
@Component
@Order(Ordered.LOWEST_PRECEDENCE)
@ConditionalOnProperty(name = "swiftdrop.seed.sample-data", havingValue = "true")
public class SampleDataSeeder implements ApplicationRunner {

    static final String SCRIPT = "db/seed/sample-data.sql";

    private final JdbcTemplate jdbcTemplate;
    private final TransactionTemplate transactionTemplate;

    public SampleDataSeeder(JdbcTemplate jdbcTemplate, PlatformTransactionManager transactionManager) {
        this.jdbcTemplate = jdbcTemplate;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
    }

    @Override
    public void run(ApplicationArguments args) throws IOException {
        String sql = new ClassPathResource(SCRIPT).getContentAsString(StandardCharsets.UTF_8);
        try {
            // One call: the PostgreSQL driver splits the statements itself and understands $$ quoting.
            transactionTemplate.executeWithoutResult(status -> jdbcTemplate.execute(sql));
            log.info("Sample data script {} ran (it adds the demo data only once)", SCRIPT);
        } catch (RuntimeException e) {
            log.error("Sample data script {} failed; nothing was added", SCRIPT, e);
        }
    }
}
