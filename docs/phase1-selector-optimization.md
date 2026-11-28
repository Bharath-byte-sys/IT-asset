# Phase 1 selector optimization

The Subscription and Domain editors fetch the selected catalog choice page. Product Add/Edit uses a lightweight active Vendor page. Employee Add/Edit uses a paged Reporting Manager search. Each new choice page returns up to 25 rows plus a next-page flag. The shared selector debounces text search, aborts superseded requests and retains the selected record when it falls outside the current page. An authoritative edit-detail response supplies existing selections, including saved inactive links. Add/Edit permission checks and save-time eligibility checks continue to apply.

## Inventory and implementation

| Selector | Current path and behavior |
| --- | --- |
| Employees | Subscription Owner uses `GET /subscriptions/catalog?kind=owners`. The directory's own paging remains available. User Accounts uses its existing bounded employee lookup with up to 50 rows. License Allocate/Reassign uses its existing 25-result search. |
| Vendors | Subscription and Domain Add/Edit use their catalog's `kind=vendors` page. New choices require active vendors and matching active products. Product Add/Edit uses `GET /vendors?choices=active`, which includes eligible vendors before they have a product. |
| Products | Subscription and Domain Add/Edit use `kind=products&vendorId=...`. The route applies the vendor and domain/non-domain restrictions in SQL. A changed Vendor clears the selected Product and its search state. |
| Subscriptions | The License Pools register filters and Add Pool use bounded eligible choices on the pool endpoints. The Cost Allocation recorded-data picker still uses its compatibility catalog and remains a paging candidate. |
| License Pools | Allocate/Reassign already limits its pool lookup to 25 entries and supports narrowing by search. The License Pools register uses server pages. |
| BUHs | The small master remains a simple dropdown. Subscription/Domain scope and organization forms reuse role-appropriate master data with seven current BUH rows. |
| Divisions | The small master remains simple. Subscription/Domain lookup is constrained to the BUH or its required legacy branch. The live master has 12 rows. |
| Departments | Subscription/Domain scope is constrained to the selected BUH and Division. Employee Add and Transfer still use the small shared Department master and existing eligibility checks. The live master has 35 rows. |
| Cost Centers | Subscription Add/Edit uses `kind=costCenters&departmentId=...` with an active center filter. A changed Department clears the selection. The Cost Center directory keeps its existing pagination. |
| Reporting Managers | Employee Add/Edit uses `GET /employees/managers?page=...`. Results include active employees with no exit date, exclude the employee being edited, and follow the existing protected employee code rules. The no-page response remains available to legacy callers. |
| Responsible IT Managers | Subscription Add/Edit uses `kind=responsibleManagers`. The lookup filters to active IT Manager accounts linked to active employees with no exit date. Owner and Manager choices require the existing editor grant. |

The local inventory contained 126 employees, 19 vendors, 16 products, 54 subscription rows, 12 license pools and 10 Cost Centers. The Subscription register filter catalog, Reports filter catalogs, Cost Allocation recorded catalog, and legacy no-controls requests can still return full collections. Vendor and product catalogs for list screens have different response needs from editor choices. No schema migration was required.

## API and performance

The opt-in choice routes accept a bounded query and page, use deterministic name and ID order, and return `{ items, pagination: { page, hasNext } }`. Name, record ID and applicable code searches use bound values. Product and Cost Center choices require the parent ID. Employee codes are searchable where the session permits them, and the Subscription choice payload does not expose them.

The isolated MySQL fixture used 1,000 employees, 1,000 subscriptions and 10,000 allocations. Seven measured responses per case ran against the same schema and route permissions.

| Comparison | p95 | Payload | SELECTs | Returned owner records |
| --- | ---: | ---: | ---: | ---: |
| Former full catalog request | 18.66 ms | 46,745 B | 10 | 1,000 plus other catalog groups |
| First bounded owner page | 7.49 ms | 1,091 B | 4 | 25 |
| Search for a matching employee code | 6.79 ms | 95 B | 4 | 1 |

These figures compare HTTP payloads and timings for the catalog and one selector request. The editor loads separate relevant selectors as they become available. The owner selection query still scans and sorts eligible employee identifiers on this fixture. The SQL limit bounds records returned to the application. These timings do not establish a production SLA.
