// The caller supplies only the database and a server-selected UTC month.
// A single upsert avoids lost increments when several requests arrive together.
export async function countDecline(db, month) {
  await db.prepare(`INSERT INTO monthly_declines(month, count) VALUES (?, 1)
    ON CONFLICT(month) DO UPDATE SET count = count + 1`).bind(month).run();
}

// Compute the lifetime total from the same read as the monthly breakdown.
export async function declineSummary(db, currentMonth) {
  const { results } = await db.prepare(
    'SELECT month, count FROM monthly_declines ORDER BY month'
  ).all();
  return {
    total: results.reduce((sum, row) => sum + row.count, 0),
    months: results.map(({ month, count }) => ({ month, count, provisional: month === currentMonth }))
  };
}
