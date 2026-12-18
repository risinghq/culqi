export interface PanelUser {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  hasPanelProd: boolean;
  hasPanelInt: boolean;
}

export interface PanelProduct {
  id: number;
  name: string;
  /** The product's code in the panel's development endpoints, such as `G` for CulqiOnline. */
  alias: string;
  /** Null for a product with no online checkout, such as QR Culqi. */
  publicKey: string | null;
  productType: { id: number; name: string; alias: string };
}

export interface PanelMerchant {
  /** The panel's own id, used in `/v1/merchants/{id}`. */
  id: number;
  /** The id the sales endpoints filter on (`200000...`). */
  merchantId: string;
  parentId: number;
  name: string;
  status: string;
  products: PanelProduct[];
}

export interface Organization {
  /** Sent as `merchant-hierarchy-id`. */
  id: number;
  ruc: string;
  name: string;
  roles: string[];
  merchants: PanelMerchant[];
}

/** The page shape of the panel's list endpoints. Rows are not typed: Culqi does not document them. */
export interface PanelPage {
  meta: { size: number; start: number; total_records: number };
  results: unknown[];
}
