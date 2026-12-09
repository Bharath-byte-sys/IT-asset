'use strict';

const {
  readId, readBuh, readDivisionCreate, readDivisionBuh, readDepartment, readEmployeeDepartment, readEmployeeTransfer, readFilters,
  readCostCenter, readCostCenterFilters, readCostCenterStatusChange, readDepartmentStatusChange, readDivisionStatusChange,
  readEmployeeDirectoryFilters, readEmployeeManagerFilters, readEmployeeCreate, readEmployeeEdit,
  readEmployeeActivation, readEmployeeDeactivation,
} = require('./organization.validation.js');

function hideProtectedHeadCode(response, item) {
  if (!codesAreProtected(response) || !item.headEmployee)
    return item;
  const { id, fullName } = item.headEmployee;
  return { ...item, headEmployee: { id, fullName } };
}

function codesAreProtected(response) {
  return response.locals.auth.developmentEmployeeCodeLogin || response.locals.auth.employeeCodesHidden;
}

function protectedReadOptions(response) {
  return codesAreProtected(response) ? { hideEmployeeBuhCodes: true, hideEmployeeCode: true } : undefined;
}

function includeManagedAccountStatus(response) {
  return response.locals.auth.user.role === 'it_manager' && response.locals.employeeActions.edit
    ? { includeManagedAccountStatus: true } : {};
}

function splitEmployeeAccountActions(item, actions) {
  const { hasLinkedAccount, ...profile } = item;
  if (hasLinkedAccount === undefined) return { item: profile, actions };
  const canManageAccount = actions.edit && !hasLinkedAccount;
  return { item: profile, actions: { ...actions, editWorkEmail: canManageAccount,
    activate: canManageAccount, deactivate: canManageAccount, markExited: canManageAccount } };
}

function createOrganizationController(service) {
  const itemId = (request) => readId(request.params.id, 'Record');
  const actorId = response => readId(response.locals.auth.user.id, 'Operator');
  const assignEmployeeDepartment = async (request, response) => {
    const item = await service.updateEmployee(itemId(request), readEmployeeDepartment(request.body),
      protectedReadOptions(response), actorId(response), { ipAddress: request.ip });
    response.json({ item });
  };
  return {
    async listBuh(_request, response) {
      const items = await service.listBuh(protectedReadOptions(response));
      response.json({ items: items.map(item => hideProtectedHeadCode(response, item)), actions: response.locals.organizationActions });
    },
    async getBuh(request, response) {
      const item = await service.getBuh(itemId(request), protectedReadOptions(response));
      response.json({ item: hideProtectedHeadCode(response, item), actions: response.locals.organizationActions });
    },
    async createBuh(request, response) {
      const item = await service.createBuh(readBuh(request.body), protectedReadOptions(response),
        actorId(response), { ipAddress: request.ip });
      response.status(201).json({ item: hideProtectedHeadCode(response, item) });
    },
    async updateBuh(request, response) {
      const item = await service.updateBuh(itemId(request), readBuh(request.body, true), protectedReadOptions(response),
        actorId(response), { ipAddress: request.ip });
      response.json({ item: hideProtectedHeadCode(response, item) });
    },
    async listDivisions(request, response) {
      const items = await service.listDivisions({ ...readFilters(request.query, ['buhId']), ...protectedReadOptions(response) });
      response.json({ items: items.map(item => hideProtectedHeadCode(response, item)), actions: response.locals.organizationActions });
    },
    async getDivision(request, response) {
      const item = await service.getDivision(itemId(request), protectedReadOptions(response));
      response.json({ item: hideProtectedHeadCode(response, item), actions: response.locals.organizationActions });
    },
    async createDivision(request, response) {
      const item = await service.createDivision(readDivisionCreate(request.body), protectedReadOptions(response),
        actorId(response), { ipAddress: request.ip });
      response.status(201).json({ item: hideProtectedHeadCode(response, item) });
    },
    async updateDivision(request, response) {
      const { buhId, expectedImpact, divisionName } = readDivisionBuh(request.body);
      const item = await service.updateDivision(itemId(request), buhId, expectedImpact, protectedReadOptions(response),
        actorId(response), { ipAddress: request.ip, ...(divisionName && { divisionName }) });
      response.json({ item: hideProtectedHeadCode(response, item) });
    },
    async updateDivisionStatus(request, response) {
      const item = await service.updateDivisionStatus(itemId(request), readDivisionStatusChange(request.body),
        protectedReadOptions(response), actorId(response), { ipAddress: request.ip });
      response.json({ item: hideProtectedHeadCode(response, item) });
    },
    async listDepartments(request, response) {
      const items = await service.listDepartments({
        ...readFilters(request.query, ['buhId', 'divisionId']), ...protectedReadOptions(response),
      });
      response.json({ items: items.map(item => hideProtectedHeadCode(response, item)), actions: response.locals.organizationActions });
    },
    async getDepartment(request, response) {
      const item = await service.getDepartment(itemId(request), protectedReadOptions(response));
      response.json({ item: hideProtectedHeadCode(response, item), actions: response.locals.organizationActions });
    },
    async createDepartment(request, response) {
      const item = await service.createDepartment(readDepartment(request.body), protectedReadOptions(response),
        actorId(response), { ipAddress: request.ip });
      response.status(201).json({ item: hideProtectedHeadCode(response, item) });
    },
    async updateDepartment(request, response) {
      const item = await service.updateDepartment(itemId(request), readDepartment(request.body, true), protectedReadOptions(response),
        actorId(response), { ipAddress: request.ip });
      response.json({ item: hideProtectedHeadCode(response, item) });
    },
    async updateDepartmentStatus(request, response) {
      const change = readDepartmentStatusChange(request.body);
      const item = await service.updateDepartmentStatus(itemId(request), change, protectedReadOptions(response),
        actorId(response), { ipAddress: request.ip });
      response.json({ item: hideProtectedHeadCode(response, item) });
    },
    async listCostCenters(request, response) {
      const result = await service.listCostCenters({ ...readCostCenterFilters(request.query), ...protectedReadOptions(response) });
      response.json({ ...result, actions: response.locals.organizationActions });
    },
    async getCostCenter(request, response) {
      const item = await service.getCostCenter(itemId(request), protectedReadOptions(response));
      response.json({ item, actions: response.locals.organizationActions });
    },
    async createCostCenter(request, response) {
      const item = await service.createCostCenter(readCostCenter(request.body), protectedReadOptions(response), actorId(response),
        { ipAddress: request.ip });
      response.status(201).json({ item });
    },
    async updateCostCenter(request, response) {
      const item = await service.updateCostCenter(itemId(request), readCostCenter(request.body), protectedReadOptions(response), actorId(response),
        { ipAddress: request.ip });
      response.json({ item });
    },
    async updateCostCenterStatus(request, response) {
      const item = await service.updateCostCenterStatus(itemId(request), readCostCenterStatusChange(request.body), protectedReadOptions(response), actorId(response),
        { ipAddress: request.ip });
      response.json({ item });
    },
    async listEmployees(request, response) {
      const result = await service.listEmployees({
        ...readEmployeeDirectoryFilters(request.query), ...protectedReadOptions(response), ...includeManagedAccountStatus(response),
      });
      const actions = response.locals.employeeActions;
      const items = result.items.map(employee => {
        if (employee.hasLinkedAccount === undefined) return employee;
        const { item, actions: employeeActions } = splitEmployeeAccountActions(employee, actions);
        return { ...item, actions: employeeActions };
      });
      response.json({ ...result, items, actions });
    },
    async listEmployeeManagers(request, response) {
      const filters = readEmployeeManagerFilters(request.query);
      const result = await service.listEmployeeManagers({ ...filters, ...protectedReadOptions(response) });
      response.json(filters.page === undefined ? { items: result } : result);
    },
    async getEmployee(request, response) {
      const item = await service.getEmployee(itemId(request), {
        ...protectedReadOptions(response), ...includeManagedAccountStatus(response),
        includeAllocations: response.locals.readEmployeeAllocations,
      });
      response.json(splitEmployeeAccountActions(item, response.locals.employeeActions));
    },
    async createEmployee(request, response) {
      const item = await service.createEmployee(readEmployeeCreate(request.body), actorId(response), protectedReadOptions(response),
        { ipAddress: request.ip });
      response.status(201).json({ item });
    },
    async updateEmployee(request, response) {
      // Retain the original initial-assignment request shape for clients that explicitly send only a department.
      if (request.body && Object.keys(request.body).length === 1 && Object.hasOwn(request.body, 'departmentId')) {
        return assignEmployeeDepartment(request, response);
      }
      const item = await service.editEmployee(itemId(request), readEmployeeEdit(request.body),
        actorId(response), protectedReadOptions(response), {
          ipAddress: request.ip, allowLinkedAccountEmail: response.locals.auth.user.role === 'admin',
        });
      response.json({ item });
    },
    assignEmployeeDepartment,
    async activateEmployee(request, response) {
      readEmployeeActivation(request.body);
      const item = await service.setEmployeeActiveStatus(itemId(request), true, null, actorId(response), protectedReadOptions(response),
        { ipAddress: request.ip });
      response.json({ item });
    },
    async deactivateEmployee(request, response) {
      const reason = readEmployeeDeactivation(request.body);
      const item = await service.setEmployeeActiveStatus(itemId(request), false, reason, actorId(response), protectedReadOptions(response),
        { ipAddress: request.ip });
      response.json({ item });
    },
    async listEmployeeOrganizationHistory(request, response) {
      response.json(await service.listEmployeeOrganizationHistory(itemId(request), protectedReadOptions(response)));
    },
    async transferEmployee(request, response) {
      const item = await service.transferEmployee(itemId(request), readEmployeeTransfer(request.body),
        readId(response.locals.auth.user.id, 'Operator'), protectedReadOptions(response), { ipAddress: request.ip });
      response.json({ item });
    },
  };
}

module.exports = { createOrganizationController };
