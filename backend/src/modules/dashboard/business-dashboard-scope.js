'use strict';

// A grant is a predicate on one ownership dimension. OR keeps overlapping
// grants from joining or counting an underlying subscription/ledger row twice.
function restrictToOrganizationGrants(query, grants, columns) {
  return query.where(group => {
    let covered = false;
    for (const [level, column] of Object.entries(columns)) {
      const ids = grants.filter(grant => grant.level === level).map(grant => grant.id);
      if (ids.length) {
        group.orWhereIn(column, ids);
        covered = true;
      }
    }
    if (!covered) group.whereIn(Object.values(columns)[0], []);
  });
}

module.exports = { restrictToOrganizationGrants };
