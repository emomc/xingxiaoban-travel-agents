'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {ROLE_CONTRACTS,EXECUTION_CONTRACT,getRoleContract,listRoleContracts,getRoleContractsManifest}=require('./role-contracts.cjs');
const {ROLES,Store}=require('./core.cjs');

test('八角色编号名称和声明依赖与当前真实ROLES一致，依赖无环且不越序',()=>{
 const roles=listRoleContracts();assert.equal(roles.length,8);
 for(const actual of ROLES){const c=getRoleContract(actual.id);assert.equal(c.name,actual.name);assert.deepEqual(c.dependencies,actual.dependencies);for(const dep of c.dependencies)assert.ok(Number(dep)<Number(c.id));}
 assert.deepEqual(roles.map(x=>x.id),['01','02','03','04','05','06','07','08']);assert.equal(getRoleContract('__proto__'),null);assert.equal(getRoleContract('09'),null);assert.equal(getRoleContract(1),null);assert.equal(getRoleContract('1').id,'01');
});

test('每个角色提供可序列化输入输出与控制边界，契约不自行变成运行时校验器',()=>{
 const manifest=getRoleContractsManifest();assert.equal(manifest.descriptionOnly,true);assert.equal(manifest.runtimeValidationImplementedHere,false);assert.doesNotThrow(()=>JSON.stringify(manifest));
 for(const c of manifest.roles){for(const key of ['requiredInputs','optionalInputs','dispatchConditions','pauseConditions','blockedConditions','userDecisionGates','evidenceRequirements','invalidation','parallelBoundary','sourceFiles'])assert.ok(Array.isArray(c[key])&&c[key].length,c.id+' '+key);assert.deepEqual(c.outputSchema.required,['role','status','data']);assert.equal(c.outputSchema.properties.role.const,c.id);assert.deepEqual(c.outputSchema.properties.status.enum,['ready','draft','needs_input','blocked']);assert.equal(c.outputSchema.properties.questions.maxItems,2);assert.equal(c.outputSchema.properties.data.additionalProperties,true);for(const file of c.sourceFiles)assert.ok(fs.existsSync(require('node:path').join(__dirname,file)),file);}
});

test('契约声明当前平台顺序模型和每操作两项只读边界，不宣称独立API、八模型并发或已购票',()=>{
 const e=getRoleContractsManifest().execution;assert.equal(e.modelExecution,'platform_model_nodes');assert.equal(e.independentAgentApiConfigured,false);assert.equal(e.modelParallelDispatchImplemented,false);assert.equal(e.parallelReadOnly.maxConcurrentPerOperation,2);assert.equal(e.parallelReadOnly.notAGlobalServiceLimit,true);assert.equal(e.bookingActionsPerformed,false);assert.equal(e.directProviderConnectionsAudited,false);
 for(const role of listRoleContracts())assert.equal(role.execution.modelParallelDispatchImplemented,false);
});

test('按腿交通与整套往返使用不同输出壳，不把请求日期、团体库存或确认数量授权给模型',()=>{
 const c=getRoleContract('04');assert.equal(c.outputVariants.length,2);assert.match(c.outputVariants[0].shape,/outbound,return/);assert.match(c.outputVariants[1].shape,/train/);assert.ok(c.controllerOwnedFields.includes('arrivalDateExact'));assert.ok(c.controllerOwnedFields.includes('groupInventoryConfirmed'));
 const budget=getRoleContract('06');for(const field of ['confirmedQuantity','includedInPlan','summary','withinBudget'])assert.ok(budget.controllerOwnedFields.includes(field));assert.ok(!Object.hasOwn(budget.outputSchema.properties.data.properties,'summary'));assert.match(budget.evidenceRequirements.join(' '),/整数分/);assert.match(budget.evidenceRequirements.join(' '),/reference_only/);
});

test('契约getter不泄露共享可变对象，常量深冻结且无core循环导入',()=>{
 const a=getRoleContract('03');a.name='changed';a.outputSchema.properties.role.const='99';a.dependencies.push('99');assert.equal(getRoleContract('03').name,'景点筛选师');assert.equal(getRoleContract('03').outputSchema.properties.role.const,'03');assert.deepEqual(getRoleContract('03').dependencies,['01','02']);assert.ok(Object.isFrozen(ROLE_CONTRACTS['03'].outputSchema.properties));assert.ok(Object.isFrozen(EXECUTION_CONTRACT.parallelReadOnly));assert.doesNotMatch(fs.readFileSync(require('node:path').join(__dirname,'role-contracts.cjs'),'utf8'),/require\s*\(/);
});

test('真实Store任务包满足声明的结构必需项，缺日期仍是需求状态而非契约补值',t=>{
 const store=new Store(':memory:','role-contract-synthetic-000000000000000000');t.after(()=>store.db.close());const identity={tenantId:'353067',actorId:'role-contract',conversationId:'no-network'},p=store.begin(identity,'从呼和浩特出发去包头，周末研学2天含往返，20名师生，人均500元，注重实践，先出讨论草案。','contract-input');assert.equal(p.roleId,'01');const input=JSON.parse(store.db.prepare('SELECT input FROM tasks WHERE task_id=?').get(p.taskId).input);for(const path of getRoleContract('01').requiredInputs)assert.ok(Object.hasOwn(input,path),path);assert.equal(input.requirements.travelDate,'周末');assert.equal(input.requirements.travelDateExact,undefined);assert.match(getRoleContract('01').evidenceRequirements.join(' '),/不从日号猜年月/);
});
