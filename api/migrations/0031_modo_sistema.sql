-- Fase A2: modo de operación. 'pruebas' permite limpiar los datos desde /mantenimiento; 'produccion' lo bloquea.
-- No está en el catálogo de Configuración a propósito: desde el panel solo se puede pasar a producción.
INSERT OR IGNORE INTO configuracion (clave, valor) VALUES ('sistema.modo', 'pruebas');
