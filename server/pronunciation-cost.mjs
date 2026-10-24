export function hourlyReservation(config, sample) {
  if (!Number.isFinite(config.hourlyPrice) || config.hourlyPrice <= 0 || config.hourlyPrice > 100) throw new Error('评测小时单价无效。');
  return reservation('audio-seconds', config.hourlyPrice / 3600, Math.ceil(sample.durationSeconds));
}

export function creditReservation(config) {
  if (!Number.isFinite(config.unitPrice) || config.unitPrice <= 0 || config.unitPrice > 1
    || !Number.isSafeInteger(config.reservedUnits) || config.reservedUnits < 1 || config.reservedUnits > 100) throw new Error('评测按次数计费配置无效。');
  return reservation('reserved-credits', config.unitPrice, config.reservedUnits);
}

function reservation(model, unitPrice, units) {
  if (!Number.isSafeInteger(units) || units <= 0 || units > 100) throw new Error('评测预算预留单位无效。');
  return { model, unitPrice, units, amount: Number((unitPrice * units).toFixed(8)) };
}
