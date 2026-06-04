const locationsRepository = require('./locations.repository');
const accountsService = require('../accounts/accounts.service');
const destinationsService = require('../destinations/destinations.service');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');

async function createLocation({
  account_id,
  name,
  name_ar,
  destination_id,
  latitude,
  longitude,
  address_line,
  contact_name,
  phone_number,
}) {
  const account = await accountsService.getAccountById(account_id);

  if (!account) {
    throw new Error('account_not_found');
  }

  if (account.account_type === 'customer') {
    const existingLocationsCount = await locationsRepository.countActiveByAccountId(account_id);

    if (existingLocationsCount >= 1) {
      throw new Error('customer_account_location_limit_reached');
    }
  }

  const destination = await destinationsService.getDestinationById(destination_id);

  if (!destination) {
    throw new Error('destination_not_found');
  }

  const existing = await locationsRepository.findByAccountAndName(account_id, name);

  if (existing) {
    throw new Error('location_already_exists');
  }

  try {
    return await locationsRepository.createLocation({
      account_id,
      name,
      name_ar,
      destination_id,
      latitude,
      longitude,
      address_line,
      contact_name,
      phone_number,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new Error('location_already_exists');
    }
    throw error;
  }
}

async function getLocationById(id) {
  return await locationsRepository.findById(id);
}

// Single source of truth for "an account's active locations". A linked
// partner's served-city coverage and a service route's destination-branch
// resolution are the SAME underlying fact — the linked account's active
// locations — so both consume these helpers instead of re-deriving the
// filter. Definition lives only here: active = `is_active: true` (locations
// have no `is_deleted`); a served city = `location.destination_id`. The
// name-ascending sort is preserved (route branch canonicality depends on it).
async function getActiveAccountLocations(account_id) {
  if (!account_id) {
    return [];
  }
  return await locationsRepository.findAll({ account_id, is_active: true });
}

// Distinct served-city ids for an account, deduped by `destination_id`,
// preserving the name-ascending location order from getActiveAccountLocations.
async function getAccountServedCityIds(account_id) {
  const locations = await getActiveAccountLocations(account_id);
  const seen = new Set();
  const cityIds = [];
  for (const location of locations) {
    if (!location || !location.destination_id) continue;
    const key = String(location.destination_id);
    if (seen.has(key)) continue;
    seen.add(key);
    cityIds.push(location.destination_id);
  }
  return cityIds;
}

async function listLocations({ account_id, destination_id, include_inactive = false } = {}) {
  const is_active = include_inactive === true ? undefined : true;

  return await locationsRepository.findAll({
    account_id,
    destination_id,
    is_active,
  });
}

async function updateLocation(id, update) {
  const existingLocation = await locationsRepository.findById(id);

  if (
    existingLocation &&
    typeof update.name === 'string' &&
    update.name !== existingLocation.name
  ) {
    const duplicate = await locationsRepository.findByAccountAndName(
      existingLocation.account_id,
      update.name,
    );

    if (duplicate && String(duplicate._id) !== String(existingLocation._id)) {
      throw new Error('location_already_exists');
    }
  }

  try {
    return await locationsRepository.updateById(id, update);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new Error('location_already_exists');
    }
    throw error;
  }
}

async function deactivateLocation(id) {
  return await locationsRepository.updateById(id, {
    is_active: false,
  });
}

module.exports = {
  createLocation,
  getLocationById,
  getActiveAccountLocations,
  getAccountServedCityIds,
  listLocations,
  updateLocation,
  deactivateLocation,
};
