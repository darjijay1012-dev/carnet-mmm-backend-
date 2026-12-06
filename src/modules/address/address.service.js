import ApiError from "../../utils/ApiError.js";
import { withOptionalTransaction } from "../../utils/tx.js";
import { reverseGeocode as reverseGeocodeRemote } from "../../services/geocode.service.js";
import { lookupPincodeDetailed } from "../../services/pincode.service.js";
import Address from "./address.model.js";

// Addresses used to carry a hardcoded "Delivers Tomorrow" estimate for every
// pincode. Delivery dates are now set per order by the admin, so none here.
const decorate = (addr) => addr;

export const listAddresses = async (userId) => {
  const docs = await Address.find({ userId, isDeleted: false })
    .sort({ isDefault: -1, updatedAt: -1 })
    .lean();
  return docs.map((d) => decorate({ ...d, id: d._id, _id: undefined }));
};

export const createAddress = async (userId, payload) =>
  withOptionalTransaction(async (session) => {
    if (payload.isDefault) {
      await Address.updateMany({ userId, isDefault: true }, { $set: { isDefault: false } }, { session });
    } else {
      const count = await Address.countDocuments({ userId, isDeleted: false }).session(session);
      if (count === 0) payload.isDefault = true;
    }
    const [doc] = await Address.create([{ ...payload, userId }], { session });
    return decorate(doc.toJSON());
  });

export const updateAddress = async (userId, id, payload) => {
  const doc = await Address.findOne({ _id: id, userId, isDeleted: false });
  if (!doc) throw ApiError.notFound("ADDRESS_NOT_FOUND");
  Object.assign(doc, payload);
  if (payload.isDefault === true) {
    await Address.updateMany(
      { userId, _id: { $ne: id }, isDefault: true },
      { $set: { isDefault: false } },
    );
  }
  await doc.save();
  return decorate(doc.toJSON());
};

export const deleteAddress = async (userId, id) => {
  const doc = await Address.findOne({ _id: id, userId, isDeleted: false });
  if (!doc) throw ApiError.notFound("ADDRESS_NOT_FOUND");
  doc.isDeleted = true;
  doc.isDefault = false;
  await doc.save();

  const hasDefault = await Address.exists({ userId, isDefault: true, isDeleted: false });
  if (!hasDefault) {
    const next = await Address.findOne({ userId, isDeleted: false }).sort({ updatedAt: -1 });
    if (next) {
      next.isDefault = true;
      await next.save();
    }
  }
};

export const setDefault = async (userId, id) => {
  const target = await Address.findOne({ _id: id, userId, isDeleted: false });
  if (!target) throw ApiError.notFound("ADDRESS_NOT_FOUND");
  await Address.updateMany({ userId }, { $set: { isDefault: false } });
  target.isDefault = true;
  await target.save();
  return decorate(target.toJSON());
};

export const reverseGeocode = async ({ lat, lng }) => {
  const result = await reverseGeocodeRemote({ lat, lng });
  if (!result) throw ApiError.badGateway("GEOCODE_FAILED", "Could not resolve coordinates");
  return result;
};

export const checkServiceability = async (pincode) => {
  const result = await lookupPincodeDetailed(pincode);
  if (result.status === "unavailable") {
    // India Post didn't answer: don't turn the customer away over our lookup.
    // No city/state is filled; they type them, and `verified` says so.
    return { serviceable: true, verified: false, city: null, state: null, deliveryDays: null, codAvailable: true };
  }
  if (result.status === "not_found") {
    return { serviceable: false, deliveryDays: null, codAvailable: false };
  }
  const lookup = result.locality;
  return {
    serviceable: true,
    city: lookup.city,
    state: lookup.state,
    deliveryDays: 1,
    codAvailable: true,
  };
};
