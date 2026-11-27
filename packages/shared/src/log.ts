type Severity = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR';

/** Log estruturado em JSON de uma linha, que o Cloud Logging interpreta (severity, message). */
export function log(severity: Severity, message: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ severity, message, time: new Date().toISOString(), ...fields });
  if (severity === 'ERROR' || severity === 'WARNING') console.error(line);
  else console.log(line);
}
