import type { InvoiceData } from "./schemas/invoice.js";

// Maps invoice data from the shape of the tool schemas to the shape the POP API reads.

type Address = NonNullable<InvoiceData["pdf"]>["head"]["billing"][number];

/** The page prints these fields in this order and ignores address_2. */
function toPageAddress(address: Address): Record<string, string | undefined> {
  return {
    first_name: address.first_name,
    last_name: address.last_name,
    company: address.company,
    address_1: [address.address_1, address.address_2].filter(Boolean).join(", "),
    city: address.city,
    state: address.state,
    postcode: address.postcode,
    country: address.country,
    email: address.email,
    phone: address.phone,
  };
}

function customerAddress({ transferee_client: { personal_data: person, place } }: InvoiceData): Address {
  return {
    first_name: person.first_name,
    last_name: person.last_name,
    company: person.company_name,
    address_1: place.address,
    city: place.city,
    state: place.province_id,
    postcode: place.zip_code,
    country: place.country_id,
    email: person.email,
  };
}

function supplierAddress({ transfer_lender: { place } }: InvoiceData): string {
  const city = [place.zip_code, place.city, place.province_id && `(${place.province_id})`].filter(Boolean).join(" ");
  return [place.address, city, place.country_id].filter(Boolean).join(", ");
}

/** The API reads connected_invoice_data as one object, while the schema takes a list of one. */
export function toApiData(data: InvoiceData): Record<string, unknown> {
  const { connected_invoice_data: originals, ...rest } = data;
  return originals?.length ? { ...rest, connected_invoice_data: originals[0] } : rest;
}

/**
 * For documents with a page (PDF, HTML, ZUGFeRD). The API reads the addresses from
 * data.pdf.billing and data.pdf.shipping, one object each, while the schema takes
 * lists in data.pdf.head. Without a billing address, or with one that has no name,
 * the customer of the invoice is used.
 */
export function toApiPageData(data: InvoiceData): Record<string, unknown> & { pdf: Record<string, unknown> } {
  const customer = customerAddress(data);
  const given = data.pdf?.head.billing[0];
  const billing = !given
    ? customer
    : given.company || given.first_name || given.last_name
      ? given
      : { ...given, first_name: customer.first_name, last_name: customer.last_name, company: customer.company };
  const shipping = data.pdf?.head.shipping?.[0];
  return {
    ...toApiData(data),
    pdf: {
      ...data.pdf,
      head: { ...data.pdf?.head, store_info_address: data.pdf?.head.store_info_address.trim() || supplierAddress(data) },
      billing: toPageAddress(billing),
      ...(shipping ? { shipping: toPageAddress(shipping) } : {}),
    },
  };
}
