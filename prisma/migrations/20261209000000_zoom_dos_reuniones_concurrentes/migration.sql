UPDATE "CuentaProveedor" AS cuenta
SET "limiteConcurrente" = 2
FROM "ProveedorReunion" AS proveedor
WHERE cuenta."proveedorId" = proveedor.id
  AND proveedor.tipo = 'ZOOM'
  AND cuenta."tieneLicencia"
  AND (cuenta."limiteConcurrente" IS NULL OR cuenta."limiteConcurrente" = 1);
