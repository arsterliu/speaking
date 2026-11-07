import {requireValue} from './errors.mjs';

export const defaultAuthoringTimeoutSeconds=600;
export function authoringTimeoutSeconds(value=defaultAuthoringTimeoutSeconds){
  requireValue(Number.isInteger(value)&&value>=30&&value<=3600,'AUTHORING_INVALID','等待上限须为 30—3600 秒的整数。');
  return value;
}
export const authoringTimeoutMs=connection=>authoringTimeoutSeconds(connection.timeout_seconds??defaultAuthoringTimeoutSeconds)*1000;
// This is a budget reservation, never a claim about actual provider usage.
export const unknownUsageReservation=(purpose,remaining)=>Math.min(remaining,purpose==='generate'?50000:20000);
