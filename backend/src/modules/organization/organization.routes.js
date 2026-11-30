'use strict';

const { Router } = require('express');
const { authenticate } = require('../../middleware/authenticate.js');
const { authorize, listRolePermissions } = require('../../middleware/authorize.js');
const { authOrigin, cookieSettings, requireCsrf } = require('../auth/auth.http.js');
const { createOrganizationController } = require('./organization.controller.js');
const { createOrganizationService } = require('./organization.service.js');
const { viewPermission, managePermission, canViewOrganization, canManageOrganization } = require('./organization.permissions.js');
const { createLicenseExitService } = require('../licenses/license-exit.service.js');

function createOrganizationRoutes(auth, loadPermissions = listRolePermissions,
  service = createOrganizationService(), exit = createLicenseExitService()) {
  const origin = authOrigin(auth.origin, 'GET, POST, PUT, OPTIONS');
  const statusOrigin = authOrigin(auth.origin, 'PATCH, OPTIONS');
  const authenticateSession = authenticate(auth);
  const authenticateRead = authenticate(auth, { allowPreviewRead: true });
  const csrf = requireCsrf(auth.origin, cookieSettings(auth.secureCookies, auth.cookieNamespace).csrf);
  const controller = createOrganizationController(service);
  const hasPermission = async (id, role, code, development) =>
    (await loadPermissions(id, role, [code], development)).includes(code);
  const staff = ['admin', 'it_manager'];
  const canManage = canManageOrganization(loadPermissions);
  const read = [authenticateRead, authorize(staff, { permission: viewPermission, scope: 'global' }, canViewOrganization(loadPermissions))];
  const write = [authenticateSession, authorize(staff, { permission: managePermission, scope: 'global' }, canManage), csrf];
  const organizationActions = async (_request, response, next) => {
    const { user, developmentEmployeeCodeLogin } = response.locals.auth;
    response.locals.organizationActions = {
      view: true,
      edit: await canManage(user.id, user.role, null, developmentEmployeeCodeLogin),
    };
    next();
  };

  const organization = Router();
  organization.options(['/cost-centers/:id/status', '/departments/:id/status', '/divisions/:id/status'], statusOrigin);
  organization.use(origin);
  organization.get('/buh', ...read, organizationActions, controller.listBuh);
  organization.get('/buh/:id', ...read, organizationActions, controller.getBuh);
  organization.post('/buh', ...write, controller.createBuh);
  organization.put('/buh/:id', ...write, controller.updateBuh);
  organization.get('/divisions', ...read, organizationActions, controller.listDivisions);
  organization.get('/divisions/:id', ...read, organizationActions, controller.getDivision);
  organization.post('/divisions', ...write, controller.createDivision);
  organization.put('/divisions/:id', ...write, controller.updateDivision);
  organization.patch('/divisions/:id/status', statusOrigin, ...write, controller.updateDivisionStatus);
  organization.get('/departments', ...read, organizationActions, controller.listDepartments);
  organization.get('/departments/:id', ...read, organizationActions, controller.getDepartment);
  organization.post('/departments', ...write, controller.createDepartment);
  organization.put('/departments/:id', ...write, controller.updateDepartment);
  organization.patch('/departments/:id/status', statusOrigin, ...write, controller.updateDepartmentStatus);

  organization.get('/cost-centers', ...read, organizationActions, controller.listCostCenters);
  organization.get('/cost-centers/:id', ...read, organizationActions, controller.getCostCenter);
  organization.post('/cost-centers', ...write, controller.createCostCenter);
  organization.put('/cost-centers/:id', ...write, controller.updateCostCenter);
  organization.patch('/cost-centers/:id/status', statusOrigin, ...write, controller.updateCostCenterStatus);

  const employees = Router();
  employees.use(origin);
  const employeeActions = async (_request, response, next) => {
    const { user, developmentEmployeeCodeLogin } = response.locals.auth;
    const canManageEmployees = await canManage(user.id, user.role, null, developmentEmployeeCodeLogin);
    response.locals.employeeActions = {
      add: canManageEmployees, edit: canManageEmployees, markExited: canManageEmployees, transfer: canManageEmployees,
      deactivate: canManageEmployees, activate: canManageEmployees, import: canManageEmployees, viewOrganizationHistory: true,
    };
    next();
  };
  const readEmployeeAllocations = async (_request, response, next) => {
    const { user, developmentEmployeeCodeLogin } = response.locals.auth;
    response.locals.readEmployeeAllocations = await hasPermission(user.id, user.role, 'licenses.view', developmentEmployeeCodeLogin);
    next();
  };
  employees.get('/', ...read, employeeActions, controller.listEmployees);
  employees.get('/managers', ...read, controller.listEmployeeManagers);
  employees.post('/', ...write, controller.createEmployee);
  employees.get('/:id/organization-history', ...read, controller.listEmployeeOrganizationHistory);
  employees.get('/:id', ...read, employeeActions, readEmployeeAllocations, controller.getEmployee);
  employees.put('/:id', ...write, controller.updateEmployee);
  employees.post('/:id/assignment', ...write, controller.assignEmployeeDepartment);
  employees.post('/:id/deactivate', ...write, controller.deactivateEmployee);
  employees.post('/:id/activate', ...write, controller.activateEmployee);
  employees.post('/:id/transfer', ...write, controller.transferEmployee);
  employees.post('/:id/exit', ...write, async (request, response) => {
    const item = await exit.markExited(request.params.id, request.body, response.locals.auth.user.id,
      { ipAddress: request.ip });
    response.json({ item });
  });

  organization.use(authenticateSession);
  employees.use(authenticateSession);
  return { organization, employees };
}

module.exports = { createOrganizationRoutes };
