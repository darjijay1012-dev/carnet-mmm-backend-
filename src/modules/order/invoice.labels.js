// GST e-way bill state master, with spellings used in Indian postal addresses.
// https://docs.ewaybillgst.gov.in/apidocs/state-code.html
const stateCodes = {
  "jammu and kashmir": "01", "himachal pradesh": "02", punjab: "03", chandigarh: "04",
  uttarakhand: "05", haryana: "06", delhi: "07", "new delhi": "07", "nct of delhi": "07",
  rajasthan: "08", "uttar pradesh": "09", bihar: "10", sikkim: "11", "arunachal pradesh": "12",
  nagaland: "13", manipur: "14", mizoram: "15", tripura: "16", meghalaya: "17", assam: "18",
  "west bengal": "19", jharkhand: "20", odisha: "21", orissa: "21", chhattisgarh: "22",
  "madhya pradesh": "23", gujarat: "24", "dadra and nagar haveli and daman and diu": "26",
  "dadra and nagar haveli": "26", "daman and diu": "26", maharashtra: "27", karnataka: "29",
  goa: "30", lakshadweep: "31", kerala: "32", "tamil nadu": "33", puducherry: "34",
  pondicherry: "34", "andaman and nicobar": "35", "andaman and nicobar islands": "35",
  telangana: "36", "andhra pradesh": "37", ladakh: "38", "other territory": "97",
};

export const placeOfSupply = (order) => {
  const state = order.address?.state?.trim();
  if (!state || order.orderType !== "bulk") return state;
  const key = state.toLowerCase().replace(/&/g, " and ").replace(/\s+/g, " ").trim();
  return Object.hasOwn(stateCodes, key) ? `${state} (${stateCodes[key]})` : state;
};

export const invoiceDiscountLabel = (order) => {
  // Bulk requests (modules/bulkInquiry) are priced by hand: a plain discount.
  if (order.bulkRequest) return Number(order.discount) > 0 ? "Discount" : null;
  if (order.orderType === "bulk") return `Bulk discount (${order.bulk?.discountPct ?? 0}%)`;
  return order.couponCode ? `Discount (${order.couponCode})` : null;
};

export const invoiceDeliveryLabel = (order) => {
  if (order.bulkRequest) return "Delivery Charge";
  const kg = order.deliveryBreakdown?.chargeableWeightKg;
  return order.orderType === "bulk" && kg > 0 ? `Delivery (${kg} kg)` : "Delivery Charge";
};
