// HyperLogLog with 12 bits for the register and 32 independent rank bits.
// The HMAC index already distributes devices uniformly. Only ranks survive
// aggregation. Prefix fragments never leave the private Worker/D1 boundary.
const SIZE = 4096;

export function registers(buckets) {
  const result = Array(SIZE).fill(0);
  for (const [index, prefix] of Object.entries(buckets)) {
    result[parseInt(index, 16)] = 1 + Math.clz32(parseInt(prefix, 16));
  }
  return result;
}

export function estimate(ranks) {
  let zeros = 0, sum = 0;
  for (const rank of ranks) {
    sum += 2 ** -rank;
    if (rank === 0) zeros++;
  }
  const raw = (0.7213 / (1 + 1.079 / SIZE)) * SIZE * SIZE / sum;
  return Math.round(zeros && raw <= 2.5 * SIZE ? SIZE * Math.log(SIZE / zeros) : raw);
}

export async function sketchDay(db, day) {
  const path = '$."' + day.slice(0, 7) + '".mask';
  // A lexicographic minimum on equal-length hex strings picks the largest
  // number of leading zero bits in each bucket.
  const result = await db.prepare(`SELECT json_group_object(bucket, smallest) AS buckets FROM (
      SELECT substr(digest,1,3) AS bucket, MIN(substr(digest,4,8)) AS smallest
      FROM devices WHERE first_day <= ? AND last_day >= ?
        AND (json_extract(history, ?) & ?) != 0 GROUP BY bucket
    )`).bind(day, day, path, 1 << (Number(day.slice(8)) - 1)).first();
  return JSON.stringify(registers(JSON.parse(result.buckets)));
}

// Bound the SQL work for a single administrative request. Every date
// must have a closed sketch, including days with no active devices.
export async function historical(db, from, to) {
  const size = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (size < 1 || size > 366) return null;
  const coverage = await db.prepare(
    'SELECT count(*) AS days FROM sketches WHERE day BETWEEN ? AND ?'
  ).bind(from, to).first();
  if (coverage.days !== size) return null;
  const merged = await db.prepare(`SELECT json_group_array(rank) AS ranks FROM (
      SELECT max(r.value) AS rank FROM sketches s, json_each(s.registers) r
      WHERE s.day BETWEEN ? AND ? GROUP BY r.key
    )`).bind(from, to).first();
  const ranks = JSON.parse(merged.ranks);
  if (ranks.length !== SIZE) return null;
  return { from, to, estimatedActive: estimate(ranks), method: 'HLL-4096', approximate: true };
}
