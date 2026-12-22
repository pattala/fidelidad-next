/**
 * Bounded operational audit log pruning helper.
 * Protects `daily_alerts_*` control documents and prunes only oldest logs when total > maxTotal.
 */
export async function pruneOperationalAuditLogs(db, options = {}) {
    const maxTotal = Math.max(200, Number(options.maxTotal ?? 1000));
    const deleteBatchSize = Math.max(10, Math.min(400, Number(options.deleteBatchSize ?? 100)));

    try {
        const col = db.collection("audit_logs");
        let total = 0;

        if (typeof col.count === "function") {
            const countSnap = await col.count().get();
            total = Number(countSnap?.data?.()?.count || 0);
        } else {
            // Mock / fallback store without .count()
            const probeSnap = await col.limit(maxTotal + deleteBatchSize + 5).get();
            total = Number(probeSnap?.size || 0);
        }

        if (total <= maxTotal) {
            return { checked: true, total, deleted: 0 };
        }

        const excess = Math.min(deleteBatchSize, total - maxTotal + Math.min(50, deleteBatchSize));
        const oldestSnap = await col
            .orderBy("timestamp", "asc")
            .limit(excess + 25)
            .get();

        if (!oldestSnap || oldestSnap.empty) {
            return { checked: true, total, deleted: 0 };
        }

        const batch = db.batch();
        let deleted = 0;
        for (const docSnap of oldestSnap.docs) {
            if (deleted >= deleteBatchSize) break;
            if (docSnap.id && String(docSnap.id).startsWith("daily_alerts_")) {
                continue;
            }
            batch.delete(docSnap.ref);
            deleted++;
        }

        if (deleted > 0) {
            await batch.commit();
        }

        return { checked: true, total, deleted };
    } catch (err) {
        console.error("[AuditUtils] Pruning error:", err?.message || err);
        return { checked: false, total: 0, deleted: 0, error: err?.message };
    }
}
