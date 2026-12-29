-- Convierte horas guardadas como "12:00 PM" a "HH:MM" de 24 h.
UPDATE reserva SET hora_servicio = printf('%02d:%s',
  CASE
    WHEN upper(trim(hora_servicio)) LIKE '%PM' AND CAST(substr(trim(hora_servicio), 1, instr(trim(hora_servicio), ':') - 1) AS INTEGER) < 12
      THEN CAST(substr(trim(hora_servicio), 1, instr(trim(hora_servicio), ':') - 1) AS INTEGER) + 12
    WHEN upper(trim(hora_servicio)) LIKE '%AM' AND CAST(substr(trim(hora_servicio), 1, instr(trim(hora_servicio), ':') - 1) AS INTEGER) = 12
      THEN 0
    ELSE CAST(substr(trim(hora_servicio), 1, instr(trim(hora_servicio), ':') - 1) AS INTEGER)
  END,
  substr(trim(hora_servicio), instr(trim(hora_servicio), ':') + 1, 2))
WHERE hora_servicio NOT GLOB '[0-2][0-9]:[0-5][0-9]';

UPDATE reserva SET hora_regreso = printf('%02d:%s',
  CASE
    WHEN upper(trim(hora_regreso)) LIKE '%PM' AND CAST(substr(trim(hora_regreso), 1, instr(trim(hora_regreso), ':') - 1) AS INTEGER) < 12
      THEN CAST(substr(trim(hora_regreso), 1, instr(trim(hora_regreso), ':') - 1) AS INTEGER) + 12
    WHEN upper(trim(hora_regreso)) LIKE '%AM' AND CAST(substr(trim(hora_regreso), 1, instr(trim(hora_regreso), ':') - 1) AS INTEGER) = 12
      THEN 0
    ELSE CAST(substr(trim(hora_regreso), 1, instr(trim(hora_regreso), ':') - 1) AS INTEGER)
  END,
  substr(trim(hora_regreso), instr(trim(hora_regreso), ':') + 1, 2))
WHERE hora_regreso IS NOT NULL AND hora_regreso NOT GLOB '[0-2][0-9]:[0-5][0-9]';