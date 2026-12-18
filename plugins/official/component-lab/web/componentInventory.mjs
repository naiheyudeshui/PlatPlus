// Compatibility entry. The host catalog owns contracts, examples and usage metadata.
import {componentCatalog} from '/platform/web/components/catalog.mjs';

export const componentInventory = componentCatalog;
export const inventoryById = id => componentCatalog.find(entry => entry.id === id) ?? null;
