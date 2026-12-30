-- Etapa 6.1: cierre formal de inventario e informe histórico (aditivo)
ALTER TABLE `Inventario`
  ADD COLUMN `fechaCierre` DATETIME(3) NULL,
  ADD COLUMN `cerradoPorId` INT NULL;

ALTER TABLE `Inventario`
  ADD CONSTRAINT `Inventario_cerradoPorId_fkey`
  FOREIGN KEY (`cerradoPorId`) REFERENCES `Usuario`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE `InformeCierre` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `inventarioId` INTEGER NOT NULL,
  `localId` INTEGER NOT NULL,
  `cerradoPorId` INTEGER NOT NULL,
  `generadoEn` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `datos` JSON NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `InformeCierre_inventarioId_key`(`inventarioId`),
  INDEX `InformeCierre_cerradoPorId_idx`(`cerradoPorId`),
  INDEX `InformeCierre_localId_idx`(`localId`),
  CONSTRAINT `InformeCierre_inventarioId_fkey` FOREIGN KEY (`inventarioId`) REFERENCES `Inventario`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `InformeCierre_localId_fkey` FOREIGN KEY (`localId`) REFERENCES `Local`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `InformeCierre_cerradoPorId_fkey` FOREIGN KEY (`cerradoPorId`) REFERENCES `Usuario`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
