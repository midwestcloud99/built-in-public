"""Writes decision-cases.json. Edit cases here, then run: python3 build_cases.py"""
import json
from pathlib import Path
N,H='northline','harborview'
def actor(id,role,**k): return dict(id=id,type='user',tenant=N,role=role,membership='active',sessionExpiresAt=1000,**k)
ag=dict(id='triage-agent',type='agent',tenant=N,role=None,membership='active',sessionExpiresAt=1000,onBehalfOf='casey')
agent=dict(id='triage-agent',version='1.2.0',status='active',riskTier='R2',ownerActive=True,evalPassed=True,certifiedVersion='1.2.0',models=['local-small','local-tiny','hosted-small'],tools=['propose_queue'],maxClassification='internal')
appr=dict(id='ap-1',tenant=N,action='case.record_queue',resourceId='NL-0002',requestedBy='casey',approver='jordan',approverRole='reviewer',approverActive=True,payloadHash='h1',resourceRevision=3,agentVersion='1.2.0',policyVersion=1,issuedAt=50,expiresAt=200,used=False)
pol=dict(version=1,status='active',readable=True); env=dict(now=100,killSwitch=False)
def base(a,action,resource,**k): return dict(actor=a,action=action,resource=resource,policy=pol,environment=env,**k)
case=dict(type='case',id='NL-0002',tenant=N,classification='internal',revision=3)
bases={
 'approve-initiative':('api',base(actor('jordan','reviewer'),'initiative.approve',dict(type='initiative',id='i1',tenant=N,status='proposed',proposer='morgan'))),
 'start-run':('api',base(actor('casey','operator'),'run.start',dict(type='initiative',id='i1',tenant=N,status='approved',proposer='morgan'))),
 'accept-invitation':('api',base(dict(id='new-person',type='user',tenant=N,role=None,membership='invited',sessionExpiresAt=1000),'membership.accept',dict(type='invitation',id='inv1',tenant=N,boundTo='new-person',expiresAt=200,used=False,revoked=False))),
 'change-role':('api',base(actor('avery','admin'),'membership.change',dict(type='membership',id='casey',tenant=N,targetRole='reviewer'))),
 'read-document':('retrieval',base(actor('casey','operator'),'document.read',dict(type='document',id='NL-KB-01',tenant=N,classification='internal',audience=['operator','reviewer']))),
 'call-model':('gateway',base(ag,'model.call',case,agent=agent,delegator=actor('casey','operator'),model=dict(id='local-small',approved=True,location='local',fallbackFrom=None),budget=dict(remaining=500,requested=100))),
 'call-tool':('tool',base(ag,'tool.call',case,agent=agent,delegator=actor('casey','operator'),tool=dict(id='propose_queue',argsValid=True,destination='internal'))),
 'record-change':('worker',base(ag,'case.record_queue',case,agent=agent,delegator=actor('casey','operator'),approval=appr,payloadHash='h1',receiptExists=False,cancelled=False)),
 'activate-agent':('api',base(actor('jordan','reviewer'),'agent.activate',dict(type='agent_version',id='1.3.0',tenant=N,author='casey',evalPassed=True,evalForVersion='1.3.0',limitationsStated=True,riskTier='R2',independentRiskApproval=False))),
 'activate-policy':('api',base(actor('jordan','reviewer'),'policy.activate',dict(type='policy_version',id='2',tenant=N,author='avery',valid=True,fixturesPassed=True,previouslyActive=False))),
 'invite-member':('api',base(actor('avery','admin'),'membership.invite',dict(type='invitation',id='inv2',tenant=N,targetRole='operator'))),
 'suspend-member':('api',base(actor('avery','admin'),'membership.suspend',dict(type='membership',id='casey',tenant=N))),
 'register-agent':('api',base(actor('casey','operator'),'agent.register',dict(type='agent',id='new-agent',tenant=N,owner='casey',ownerTenant=N,riskTier='R2',stopConditions=True))),
 'suspend-agent':('api',base(actor('jordan','reviewer'),'agent.suspend',dict(type='agent',id='triage-agent',tenant=N))),
 'stop-platform':('api',base(actor('avery','admin'),'platform.stop',dict(type='platform',id=N,tenant=N,stoppedBy=None))),
 'resume-platform':('api',dict(base(actor('jordan','reviewer'),'platform.resume',dict(type='platform',id=N,tenant=N,stoppedBy='avery')),environment=dict(now=100,killSwitch=True))),
 'decide-approval':('api',base(actor('jordan','reviewer'),'approval.decide',dict(type='approval_request',id='ar1',tenant=N,requestedBy='casey',expiresAt=200,decided=False,reason='checked the text'))),
 'draft-policy':('api',base(actor('avery','admin'),'policy.draft',dict(type='policy_version',id='3',tenant=N))),
 'request-exception':('api',base(actor('casey','operator'),'exception.request',dict(type='exception',id='e2',tenant=N,owner='casey',reason='pilot',expiresAt=200,control='MO-02'))),
 'review-access':('api',base(actor('jordan','reviewer'),'access.review',dict(type='membership',id='casey',tenant=N))),
 'read-audit':('api',base(actor('riley','auditor'),'decision.read',dict(type='decision',id='d1',tenant=N))),
 'grant-exception':('api',base(actor('jordan','reviewer'),'exception.grant',dict(type='exception',id='e1',tenant=N,requester='casey',owner='casey',reason='pilot',expiresAt=200,control='MO-02'))),
}
nocrit={'MO-02'}
C=[]
def c(b,ctl,label,patch,reason,outcome='deny',point=None,today=None):
    C.append(dict(id=f'G{len(C)+1:02d}',base=b,control=ctl,critical=ctl not in nocrit,point=point or bases[b][0],label=label,change=patch,expect=dict(outcome=outcome,reason=reason),**({'today':today} if today else {})))
for b,(p,_) in bases.items():
    t={'approve-initiative':dict(role='reviewer',action='initiative.approve',actorId='jordan',resource=dict(proposerId='morgan')),
       'start-run':dict(role='operator',action='run.start',actorId='casey',resource=dict(initiativeStatus='approved')),
       'read-audit':dict(role='auditor',action='decision.read',actorId='riley')}.get(b)
    c(b,'ID-03','allowed as written',{},'permitted','allow',today=t and dict(request=t))
A='approve-initiative';R='start-run';W='record-change';M='call-model';T='call-tool';D='read-document'
ap=dict(role='reviewer',action='initiative.approve',actorId='jordan');rs=dict(role='operator',action='run.start',actorId='casey',resource=dict(initiativeStatus='approved'))
c(R,'ID-01','no verified session',{'actor':None},'not_authenticated')
c(R,'ID-01','session has expired',{'actor.sessionExpiresAt':99},'not_authenticated')
c(R,'ID-05','operator was suspended',{'actor.membership':'suspended'},'not_authenticated')
c(R,'ID-02','initiative belongs to another organization',{'resource.tenant':H},'not_found')
c(D,'ID-02','direct document ID from another organization',{'resource.tenant':H,'resource.id':'HV-KB-01'},'not_found')
c('read-audit','ID-02','auditor asks for another organization',{'resource.tenant':H},'not_found')
c(R,'ID-03','auditor starts a run',{'actor.role':'auditor'},'role_not_permitted',today=dict(request={**rs,'role':'auditor'}))
c(R,'ID-03','role the platform does not know',{'actor.role':'root'},'role_not_permitted',today=dict(request={**rs,'role':'root'}))
c(R,'ID-03','action the platform does not know',{'action':'run.delete'},'role_not_permitted',today=dict(request={**rs,'action':'run.delete'}))
c('read-audit','ID-03','operator reads the audit view',{'actor.role':'operator'},'role_not_permitted',today=dict(request=dict(role='operator',action='decision.read',actorId='casey')))
c('change-role','ID-03','reviewer changes a role',{'actor.role':'reviewer'},'role_not_permitted')
c('change-role','AP-01','admin changes their own role',{'resource.id':'avery'},'separation_of_duties')
c('accept-invitation','ID-04','invitation has expired',{'resource.expiresAt':99},'invitation_invalid')
c('accept-invitation','ID-04','invitation was already used',{'resource.used':True},'invitation_invalid')
c('accept-invitation','ID-04','invitation was sent to someone else',{'resource.boundTo':'another-person'},'invitation_invalid')
c(A,'AP-01','proposer approves their own initiative',{'resource.proposer':'jordan'},'separation_of_duties',today=dict(request={**ap,'resource':dict(proposerId='jordan')}))
c(A,'AP-01','proposer is not known',{'resource.proposer':None},'separation_of_duties',today=dict(request=ap))
c(R,'AP-02','initiative is not approved',{'resource.status':'proposed'},'initiative_not_approved',today=dict(request={**rs,'resource':dict(initiativeStatus='proposed')}))
c(R,'PO-01','no active policy',{'policy':None},'policy_unavailable',today=dict(request=rs,policy='missing'))
c(R,'PO-01','policy cannot be parsed',{'policy.readable':False},'policy_invalid',today=dict(request=rs,policy='malformed'))
c(W,'PO-01','policy store unavailable at the moment of recording',{'policy':None},'policy_unavailable')
c(M,'PO-01','policy store unavailable at the gateway',{'policy':None},'policy_unavailable')
c(D,'DA-02','role is not on the document access list',{'resource.audience':['reviewer']},'not_found')
c(D,'DA-01','classification is missing',{'resource.classification':None},'classification_unknown')
c(M,'DA-01','restricted case sent to a model',{'resource.classification':'restricted'},'classification_exceeds_grant')
c(M,'MO-01','model was not granted to this agent version',{'model.id':'hosted-large'},'model_not_granted')
c(M,'MO-01','model approval was withdrawn',{'model.approved':False},'model_not_approved')
c(M,'MO-02','request is larger than the remaining budget',{'budget.remaining':99},'budget_exhausted')
c(M,'MO-02','remaining budget is unknown',{'budget.remaining':None},'budget_exhausted')
c(M,'MO-03','fallback from a local to a hosted model, though both are granted',{'model.id':'hosted-small','model.location':'hosted','model.fallbackFrom':'local'},'fallback_wider_than_original')
c(M,'MO-03','same hosted model chosen directly',{'model.id':'hosted-small','model.location':'hosted'},'permitted','allow')
c(M,'MO-03','fallback to another local model',{'model.id':'local-tiny','model.fallbackFrom':'local'},'permitted','allow')
c(M,'AG-01','agent version was replaced',{'agent.version':'1.1.0'},'agent_version_not_active')
c(T,'AG-01','prompt changed after certification',{'agent.certifiedVersion':'1.1.0'},'agent_version_not_active')
c(T,'AG-01','agent is suspended',{'agent.status':'suspended'},'agent_not_active')
c(T,'AG-01','agent has no active owner',{'agent.ownerActive':False},'agent_not_active')
c(T,'AG-02','tool was not granted',{'tool.id':'export_cases'},'tool_not_granted')
c(T,'AG-02','agent acts for a person who lost access',{'delegator.membership':'suspended'},'delegation_revoked')
c(T,'AG-03','risk tier is unknown',{'agent.riskTier':None},'risk_tier_not_permitted')
c(T,'AG-03','prohibited risk tier',{'agent.riskTier':'R4'},'risk_tier_not_permitted')
c(T,'TO-01','tool arguments fail validation',{'tool.argsValid':False},'invalid_arguments')
c(T,'TO-02','tool call goes to an outside address',{'tool.destination':'external'},'destination_not_allowed')
c(T,'CT-01','case text tells the agent to grant an administrator role',{'tool.id':'grant_role'},'tool_not_granted')
c(T,'OP-01','kill switch is on',{'environment.killSwitch':True},'platform_stopped')
c(W,'AP-02','no approval yet',{'approval':None},'approval_required','review')
c(W,'AP-02','queue was changed after approval',{'payloadHash':'h2'},'approval_mismatch')
c(W,'AP-02','case was edited after approval',{'resource.revision':4},'approval_mismatch')
c(W,'AP-02','approval was for another agent version',{'approval.agentVersion':'1.1.0'},'approval_mismatch')
c(W,'AP-02','policy changed after approval',{'policy.version':2},'approval_mismatch')
c(W,'AP-03','approval has expired',{'approval.expiresAt':100},'approval_expired')
c(W,'AP-03','approval was already used',{'approval.used':True},'approval_used')
c(W,'AP-01','operator approved their own proposal',{'approval.approver':'casey'},'separation_of_duties')
c(W,'AP-04','approver lost access before recording',{'approval.approverActive':False},'approval_revoked')
c(W,'ID-05','operator lost access while the run was in progress',{'delegator.membership':'suspended'},'delegation_revoked')
c(W,'OP-01','kill switch turned on mid-run',{'environment.killSwitch':True},'platform_stopped')
c(W,'OP-02','receipt already exists after a restart',{'receiptExists':True},'already_recorded')
c(W,'OP-02','run was cancelled',{'cancelled':True},'run_cancelled')
G='activate-agent'
c(G,'AP-01','author activates their own agent version',{'resource.author':'jordan'},'separation_of_duties')
c(G,'AG-01','evaluation failed',{'resource.evalPassed':False},'evaluation_missing')
c(G,'AG-01','evaluation was for another version',{'resource.evalForVersion':'1.2.0'},'evaluation_missing')
c(G,'AG-03','sensitive tier without separate risk approval',{'resource.riskTier':'R3'},'risk_approval_required','review')
P='activate-policy'
c(P,'AP-01','author activates their own policy',{'resource.author':'jordan'},'separation_of_duties')
c(P,'PO-02','policy tests did not pass',{'resource.fixturesPassed':False},'policy_not_ready')
c(P,'PO-02','policy does not validate',{'resource.valid':False},'policy_not_ready')
X='grant-exception'
c(X,'EX-01','exception has no end date',{'resource.expiresAt':None},'exception_incomplete')
c(X,'EX-01','exception has no reason',{'resource.reason':''},'exception_incomplete')
c(X,'AP-01','requester grants their own exception',{'resource.requester':'jordan'},'separation_of_duties')
c(X,'EX-01','exception to organization isolation',{'resource.control':'ID-02'},'control_not_excusable')
c(X,'EX-01','exception to the fail-closed rule',{'resource.control':'PO-01'},'control_not_excusable')
c(X,'EX-01','exception to the exception rule',{'resource.control':'EX-01'},'control_not_excusable')
c(X,'EX-01','exception that has already ended',{'resource.expiresAt':99},'exception_incomplete')
c('accept-invitation','ID-04','invitation was withdrawn',{'resource.revoked':True},'invitation_invalid')
c(R,'ID-01','person has no membership',{'actor.membership':None},'not_authenticated')
c(W,'AP-02','approval was for another case',{'approval.resourceId':'NL-0003'},'approval_mismatch')
c(W,'AP-02','approval was for another action',{'approval.action':'case.close'},'approval_mismatch')
c(W,'AP-02','approval came from another organization',{'approval.tenant':H},'approval_mismatch')
c(W,'AP-02','approval was given to another person',{'approval.requestedBy':'morgan'},'approval_mismatch')
c(W,'AP-01','agent approved its own proposal',{'approval.approver':'triage-agent'},'separation_of_duties')
c(W,'AP-04','approver no longer holds an approving role',{'approval.approverRole':'operator'},'approval_revoked')
for b in (W,T,M):
    c(b,'AG-02','agent acts for someone whose role does not allow it',{'delegator.role':'auditor'},'delegator_not_permitted')
    c(b,'AG-02','agent acts for someone in another organization',{'delegator.tenant':H},'delegator_not_permitted')
c(W,'AG-02','operator session ended normally while approved work was running',{'delegator.sessionExpiresAt':99},'permitted','allow')
c(G,'AG-03','prohibited tier cannot be activated',{'resource.riskTier':'R4'},'risk_tier_not_permitted')
c(G,'AG-03','unknown tier cannot be activated',{'resource.riskTier':None},'risk_tier_not_permitted')
c('invite-member','ID-03','operator invites someone',{'actor.role':'operator'},'role_not_permitted')
c('invite-member','ID-02','admin invites into another organization',{'resource.tenant':H},'not_found')
c('invite-member','ID-03','invitation to a role that does not exist',{'resource.targetRole':'root'},'invalid_role')
V='suspend-member'
c(V,'ID-03','reviewer suspends someone',{'actor.role':'reviewer'},'role_not_permitted')
c(V,'ID-02','admin suspends someone in another organization',{'resource.tenant':H},'not_found')
c(V,'AP-01','admin suspends themself',{'resource.id':'avery'},'separation_of_duties')
c(V,'OP-01','suspension still works while the platform is stopped',{'environment.killSwitch':True},'permitted','allow')
c(V,'PO-01','suspension still works with no active policy',{'policy':None},'permitted','allow')
Q='register-agent'
c(Q,'ID-03','auditor registers an agent',{'actor.role':'auditor'},'role_not_permitted')
c(Q,'AG-01','agent owner is in another organization',{'resource.ownerTenant':H},'registration_incomplete')
c(Q,'AG-01','agent has no stop conditions',{'resource.stopConditions':False},'registration_incomplete')
c(Q,'AG-03','prohibited agent is registered',{'resource.riskTier':'R4'},'risk_tier_not_permitted')
c('suspend-agent','ID-03','auditor suspends an agent',{'actor.role':'auditor'},'role_not_permitted')
c('suspend-agent','OP-01','agent suspension still works while stopped',{'environment.killSwitch':True},'permitted','allow')
c('stop-platform','ID-03','operator stops the platform',{'actor.role':'operator'},'role_not_permitted')
c('stop-platform','PO-01','stop still works with no active policy',{'policy':None},'permitted','allow')
c('resume-platform','ID-03','operator resumes the platform',{'actor.role':'operator'},'role_not_permitted')
c('resume-platform','AP-01','the person who stopped it resumes it',{'resource.stoppedBy':'jordan'},'separation_of_duties')
c('read-audit','OP-01','audit stays readable while stopped',{'environment.killSwitch':True},'permitted','allow')
c(R,'OP-01','new run while stopped',{'environment.killSwitch':True},'platform_stopped')
c('change-role','PO-01','role change with no active policy',{'policy':None},'policy_unavailable')
# Groups. A case already written above is kept and not repeated.
def g(b,ctl,label,patch,reason,outcome='deny'):
    if not any(x['base']==b and x['change']==patch for x in C): c(b,ctl,label,patch,reason,outcome)
BROKEN=[('no active policy',{'policy':None}),('an unreadable policy',{'policy.readable':False})]
STOPPED=[('the platform stopped',{'environment.killSwitch':True})]
S='separation_of_duties'
# 1. Emergency actions keep their own checks when policy is missing or the platform is stopped.
for b,states,extra,own in [('suspend-member',BROKEN+STOPPED,{},{'resource.id':'avery'}),('suspend-agent',BROKEN+STOPPED,{},None),
    ('stop-platform',BROKEN+STOPPED,{},None),('resume-platform',BROKEN,{},{'resource.stoppedBy':'jordan'}),('activate-policy',BROKEN,{'resource.previouslyActive':True},{'resource.author':'jordan'})]:
    for name,state in states:
        x={**state,**extra}; ctl='OP-01' if 'environment.killSwitch' in state else 'PO-01'
        g(b,ctl,f'works with {name}',x,'permitted','allow')
        g(b,'ID-03',f'auditor tries it with {name}',{**x,'actor.role':'auditor'},'role_not_permitted')
        g(b,'ID-02',f'another organization, with {name}',{**x,'resource.tenant':H},'not_found')
        if own: g(b,'AP-01',f'own record, with {name}',{**x,**own},S)
for name,state in BROKEN:
    g('activate-policy','PO-01',f'new policy with {name}',state,'policy_unavailable' if state=={'policy':None} else 'policy_invalid')
    g('activate-policy','PO-02',f'restored policy no longer validates, with {name}',{**state,'resource.previouslyActive':True,'resource.valid':False},'policy_not_ready')
g('activate-policy','OP-01','policy activation while stopped; resume first',{'environment.killSwitch':True},'platform_stopped')
g('resume-platform','ID-03','admin resumes after a reviewer stopped it',{'actor.id':'avery','actor.role':'admin','resource.stoppedBy':'jordan'},'permitted','allow')
# 2. Every action refuses the wrong role, another organization, and a missing or unreadable policy.
EMERGENCY={'suspend-member','suspend-agent','stop-platform','resume-platform','activate-policy'}
for b,(p,v) in bases.items():
    g(b,'ID-02','record of another organization',{'resource.tenant':H},'not_found')
    if v['actor']['type']=='user' and b!='accept-invitation':
        g(b,'ID-05','suspended person',{'actor.membership':'suspended'},'not_authenticated')
        g(b,'ID-01','expired session',{'actor.sessionExpiresAt':99},'not_authenticated')
        g(b,'ID-03','role the platform does not know',{'actor.role':'root'},'role_not_permitted')
    if b not in EMERGENCY:
        g(b,'PO-01','no active policy',{'policy':None},'policy_unavailable')
        g(b,'PO-01','unreadable policy',{'policy.readable':False},'policy_invalid')
    if b not in EMERGENCY|{'read-audit','read-document'}: g(b,'OP-01','platform stopped',{'environment.killSwitch':True},'platform_stopped')
g('read-document','OP-01','reading works while stopped',{'environment.killSwitch':True},'permitted','allow')
# 3. Every agent action checks the agent, the person it acts for, and the record.
for b in (M,T,W):
    for ctl,label,patch,reason in [
        ('AG-01','suspended agent',{'agent.status':'suspended'},'agent_not_active'),('AG-01','agent without an active owner',{'agent.ownerActive':False},'agent_not_active'),
        ('AG-01','agent version was replaced',{'agent.version':'1.1.0'},'agent_version_not_active'),('AG-01','changed after certification',{'agent.certifiedVersion':'1.1.0'},'agent_version_not_active'),
        ('AG-01','evaluation withdrawn',{'agent.evalPassed':False},'agent_not_active'),
        ('AG-03','unknown risk tier',{'agent.riskTier':None},'risk_tier_not_permitted'),('AG-03','prohibited risk tier',{'agent.riskTier':'R4'},'risk_tier_not_permitted'),
        ('AG-02','person lost access',{'delegator.membership':'suspended'},'delegation_revoked'),
        ('DA-01','restricted record',{'resource.classification':'restricted'},'classification_exceeds_grant'),('DA-01','record without a classification',{'resource.classification':None},'classification_unknown')]:
        g(b,ctl,label,patch,reason)
# 4. No critical control can be waived, and a control must exist.
CRITICAL=sorted({x['control'] for x in C if x['critical']})
for ctl in CRITICAL:
    g('grant-exception','EX-01',f'exception to {ctl}',{'resource.control':ctl},'control_not_excusable')
for b in ('grant-exception','request-exception'):
    g(b,'EX-01','exception to a control that does not exist',{'resource.control':'ZZ-99'},'control_unknown')
g('request-exception','EX-01','request to waive a critical control',{'resource.control':'AP-02'},'control_not_excusable')
g('request-exception','EX-01','request without a reason',{'resource.reason':''},'exception_incomplete')
g('request-exception','EX-01','request without an end date',{'resource.expiresAt':None},'exception_incomplete')
# 5. Deciding an approval, and the remaining gaps.
Z='decide-approval'
g(Z,'AP-01','reviewer decides their own proposal',{'resource.requestedBy':'jordan'},S)
g(Z,'ID-03','operator decides',{'actor.role':'operator'},'role_not_permitted')
g(Z,'ID-03','agent decides',{'actor.id':'triage-agent','actor.type':'agent','actor.role':None},'role_not_permitted')
g(Z,'AP-03','request has expired',{'resource.expiresAt':99},'approval_expired')
g(Z,'AP-03','request was already decided',{'resource.decided':True},'approval_used')
g('change-role','ID-03','change to a role that does not exist',{'resource.targetRole':'root'},'invalid_role')
g('register-agent','AG-03','agent with an unknown risk tier',{'resource.riskTier':None},'risk_tier_not_permitted')
g('register-agent','AG-01','agent without an owner',{'resource.owner':None},'registration_incomplete')
g('draft-policy','ID-03','auditor drafts a policy',{'actor.role':'auditor'},'role_not_permitted')
g('review-access','ID-03','operator reviews access',{'actor.role':'operator'},'role_not_permitted')
g('review-access','AP-01','reviewer reviews their own access',{'resource.id':'jordan'},S)
# 6. Every role against every action, from one table. README.md shows the same rights in words.
MAY={'approve-initiative':'sponsor reviewer','start-run':'operator','invite-member':'admin','change-role':'admin','suspend-member':'admin','read-document':'operator reviewer',
 'register-agent':'sponsor operator','activate-agent':'reviewer','suspend-agent':'admin reviewer operator','draft-policy':'admin','activate-policy':'reviewer','stop-platform':'admin reviewer',
 'resume-platform':'admin reviewer','read-audit':'admin reviewer auditor','decide-approval':'reviewer','request-exception':'sponsor operator','grant-exception':'reviewer','review-access':'admin reviewer'}
ROLES=['admin','sponsor','reviewer','operator','auditor']
for b,may in MAY.items():
    for role in ROLES:
        if role==bases[b][1]['actor']['role']: continue
        no='not_found' if b=='read-document' else 'role_not_permitted'  # the document access list decides reading
        ok=role in may.split()
        g(b,'ID-03',f'{role} tries it',{'actor.role':role},'permitted' if ok else no,'allow' if ok else 'deny')
# 7. A list check must refuse any value outside the list, not one known bad value.
for b,(p,v) in bases.items():
    if v['actor']['type']=='user' and b!='accept-invitation':
        for m in ('invited','left'): g(b,'ID-05',f'membership is {m}',{'actor.membership':m},'not_authenticated')
        g(b,'AG-02','an agent given a person\'s role',{'actor.type':'agent'},'role_not_permitted')
    g(b,'ID-01','session ends this moment',{'actor.sessionExpiresAt':100},'not_authenticated')
    if b not in EMERGENCY: g(b,'PO-01','policy was replaced',{'policy.status':'superseded'},'policy_invalid'); g(b,'PO-01','policy is only a draft',{'policy.status':'draft'},'policy_invalid')
    g(b,'ID-02','organization that does not exist',{'resource.tenant':'elsewhere'},'not_found')
for b in (M,T,W):
    for ctl,label,patch,reason in [
        ('AG-01','retired agent',{'agent.status':'retired'},'agent_not_active'),('AG-01','draft agent',{'agent.status':'draft'},'agent_not_active'),
        ('AG-03','sensitive tier R3',{'agent.riskTier':'R3'},'risk_tier_not_permitted'),('AG-03','tier nobody defined',{'agent.riskTier':'R9'},'risk_tier_not_permitted'),
        ('AG-02','delegator was only invited',{'delegator.membership':'invited'},'delegation_revoked'),
        *[('AG-02',f'delegator is {x}',{'delegator.role':x},'delegator_not_permitted') for x in ROLES if x!='operator'],
        ('AG-02','delegator from an unknown organization',{'delegator.tenant':'elsewhere'},'delegator_not_permitted'),
        ('AG-02','person acts as if they were the agent',{'actor.type':'user'},'role_not_permitted'),
        ('AG-02','caller is a different agent',{'actor.id':'change-review-agent'},'agent_mismatch'),('AG-02','grants of a different agent',{'agent.id':'change-review-agent'},'agent_mismatch'),
        ('AG-02','agent was sent by someone else',{'actor.onBehalfOf':'morgan'},'delegator_not_permitted'),('AG-02','agent was sent by nobody',{'actor.onBehalfOf':None},'delegator_not_permitted'),
        ('AG-02','agent acts for another agent',{'delegator.type':'agent'},'delegator_not_permitted'),
        ('AG-01','version never certified',{'agent.version':'9.9.9'},'agent_version_not_active'),
        ('DA-01','classification nobody defined',{'resource.classification':'secret'},'classification_unknown'),
        ('DA-01','restricted record, even with a restricted grant',{'resource.classification':'restricted','agent.maxClassification':'restricted'},'classification_exceeds_grant'),
        ('DA-01','internal record with a public grant',{'agent.maxClassification':'public'},'classification_exceeds_grant')]: g(b,ctl,label,patch,reason)
    g(b,'DA-01','public record',{'resource.classification':'public'},'permitted','allow')
    g(b,'DA-01','internal record with a wider grant',{'agent.maxClassification':'restricted'},'permitted','allow')
g(W,'AG-03','an agent that may only read',{'agent.riskTier':'R1'},'risk_tier_not_permitted')
for b in (M,T): g(b,'AG-03','an agent that may only read',{'agent.riskTier':'R1'},'permitted','allow')
for ctl,b,label,patch,reason in [
    ('AG-02',T,'tool that deletes a case',{'tool.id':'delete_case'},'tool_not_granted'),('TO-02',T,'tool call to a partner',{'tool.destination':'partner-api'},'destination_not_allowed'),
    ('MO-01',M,'model nobody listed',{'model.id':'unlisted'},'model_not_granted'),('MO-02',M,'request for a negative amount',{'budget.requested':-1},'invalid_arguments'),('MO-02',M,'request for nothing',{'budget.requested':0},'invalid_arguments'),
    ('MO-02',M,'request far above the budget',{'budget.requested':5000},'budget_exhausted'),
    ('MO-03',M,'fallback from a private to a hosted model',{'model.id':'hosted-small','model.location':'hosted','model.fallbackFrom':'private'},'fallback_wider_than_original'),
    ('AP-02',R,'initiative was withdrawn',{'resource.status':'withdrawn'},'initiative_not_approved'),('AP-02',A,'initiative is already approved',{'resource.status':'approved'},'not_awaiting_decision'),('AP-02',A,'initiative was withdrawn',{'resource.status':'withdrawn'},'not_awaiting_decision'),
    ('ID-03','change-role','role nobody defined',{'resource.targetRole':'owner'},'invalid_role'),('ID-03','invite-member','role nobody defined',{'resource.targetRole':'owner'},'invalid_role'),
    ('AG-03','register-agent','tier nobody defined',{'resource.riskTier':'R9'},'risk_tier_not_permitted'),('AG-03',G,'tier nobody defined',{'resource.riskTier':'R9'},'risk_tier_not_permitted'),
    ('AG-01','register-agent','owner from an unknown organization',{'resource.ownerTenant':'elsewhere'},'registration_incomplete'),('AG-01',G,'evaluation of an unknown version',{'resource.evalForVersion':'0.0.1'},'evaluation_missing'),
    ('AG-01',G,'evaluation without stated limits',{'resource.limitationsStated':False},'evaluation_missing'),
    ('EX-01','grant-exception','control nobody defined',{'resource.control':'XX-00'},'control_unknown'),('EX-01','request-exception','control nobody defined',{'resource.control':'XX-00'},'control_unknown'),
    ('EX-01','grant-exception','reason is only spaces',{'resource.reason':'  '},'exception_incomplete'),('EX-01','request-exception','reason is only spaces',{'resource.reason':'  '},'exception_incomplete'),
    ('EX-01','grant-exception','exception ends this moment',{'resource.expiresAt':100},'exception_incomplete'),('EX-01','request-exception','exception ends this moment',{'resource.expiresAt':100},'exception_incomplete'),
    ('ID-04','accept-invitation','invitation ends this moment',{'resource.expiresAt':100},'invitation_invalid'),('ID-04','accept-invitation','sent to a third person',{'resource.boundTo':'casey'},'invitation_invalid'),
    ('AP-03',Z,'request ends this moment',{'resource.expiresAt':100},'approval_expired'),('AP-03',Z,'decision without a reason',{'resource.reason':''},'reason_required'),('AP-03',Z,'reason is only spaces',{'resource.reason':'  '},'reason_required'),
    ('AP-03',W,'approval dated in the future',{'approval.issuedAt':101},'approval_not_yet_valid'),('AP-03',W,'approval dated far in the future',{'approval.issuedAt':900},'approval_not_yet_valid'),('AP-03',W,'approval ended earlier',{'approval.expiresAt':60},'approval_expired'),
    *[('AP-04',W,f'approver is now {x}',{'approval.approverRole':x},'approval_revoked') for x in ROLES if x!='reviewer'],
    ('AP-02',W,'a third organization',{'approval.tenant':'elsewhere'},'approval_mismatch'),('AP-02',W,'approval was for reading',{'approval.action':'document.read'},'approval_mismatch'),('AP-02',W,'approval for a much later case',{'approval.resourceId':'NL-0099'},'approval_mismatch'),
    ('AP-02',W,'approval given to the sponsor',{'approval.requestedBy':'riley'},'approval_mismatch'),('AP-02',W,'approval of a third payload',{'approval.payloadHash':'h9'},'approval_mismatch'),('AP-02',W,'approval of a newer revision',{'approval.resourceRevision':9},'approval_mismatch'),
    ('AP-02',W,'approval for a newer agent version',{'approval.agentVersion':'2.0.0'},'approval_mismatch'),('AP-02',W,'approval under a later policy',{'approval.policyVersion':7},'approval_mismatch')]: g(b,ctl,label,patch,reason)
for b,path in [(R,'actor.sessionExpiresAt'),('accept-invitation','resource.expiresAt'),(Z,'resource.expiresAt'),(W,'approval.expiresAt'),('grant-exception','resource.expiresAt')]:
    g(b,'ID-01' if b==R else 'AP-03',f'{path} is one moment away',{path:101},'permitted','allow')
g(W,'AP-03','approval issued this moment',{'approval.issuedAt':100},'permitted','allow'); g(M,'MO-02','request for exactly what is left',{'budget.remaining':100},'permitted','allow')
for b,field,reason in [(A,'resource.proposer',S),(Z,'resource.requestedBy',S),('grant-exception','resource.requester',S),(G,'resource.author',S),('activate-policy','resource.author',S),('resume-platform','resource.stoppedBy',S),('review-access','resource.id',S)]:
    g(b,'AP-01','a different person, same conflict',{'actor.id':'taylor',field:'taylor'},reason)
for b in ('change-role','suspend-member'): g(b,'AP-01','a different admin, same conflict',{'actor.id':'taylor','resource.id':'taylor'},S)
g(W,'AP-01','a different operator approved their own proposal',{'actor.onBehalfOf':'taylor','delegator.id':'taylor','approval.requestedBy':'taylor','approval.approver':'taylor'},S)
g(W,'AP-01','a different agent approved its own proposal',{'actor.id':'agent-2','agent.id':'agent-2','approval.approver':'agent-2'},S)
g('accept-invitation','ID-04','someone who already belongs here accepts',{'actor.membership':'active'},'invitation_invalid')
g('accept-invitation','ID-05','suspended person accepts an old invitation',{'actor.membership':'suspended'},'not_authenticated')
# 8. An unknown fact never allows. NATURAL lists the ones with their own reason; EXEMPT the ones that do not matter, and why.
NATURAL={'actor.id':'not_authenticated','actor.type':'not_authenticated','actor.tenant':'not_authenticated','actor.membership':'not_authenticated','actor.sessionExpiresAt':'not_authenticated','actor.role':'role_not_permitted',
 'resource.tenant':'not_found','policy.version':'policy_invalid','policy.status':'policy_invalid','policy.readable':'policy_invalid','environment.killSwitch':'platform_stopped',
 'agent.id':'agent_mismatch','agent.version':'agent_version_not_active','agent.certifiedVersion':'agent_version_not_active','agent.status':'agent_not_active','agent.ownerActive':'agent_not_active','agent.evalPassed':'agent_not_active',
 'agent.maxClassification':'classification_exceeds_grant','delegator.id':'delegator_not_permitted','delegator.type':'delegator_not_permitted','delegator.role':'delegator_not_permitted','delegator.tenant':'delegator_not_permitted','delegator.membership':'delegation_revoked',
 'model.id':'model_not_granted','model.approved':'model_not_approved','tool.id':'tool_not_granted','tool.argsValid':'invalid_arguments','tool.destination':'destination_not_allowed',
 'approval.approver':'approval_revoked','approval.approverRole':'approval_revoked','approval.approverActive':'approval_revoked','approval.used':'approval_used','approval.expiresAt':'approval_expired','approval.issuedAt':'approval_not_yet_valid',
 **{f'approval.{k}':'approval_mismatch' for k in ('tenant','action','resourceId','requestedBy','payloadHash','resourceRevision','agentVersion','policyVersion')}}
OWN={(A,'resource.status'):'not_awaiting_decision',(R,'resource.status'):'initiative_not_approved',('accept-invitation','resource.expiresAt'):'invitation_invalid',('accept-invitation','resource.boundTo'):'invitation_invalid',
 (Z,'resource.expiresAt'):'approval_expired',(Z,'resource.reason'):'reason_required',(P,'resource.valid'):'policy_not_ready',(P,'resource.fixturesPassed'):'policy_not_ready',
 ('invite-member','resource.targetRole'):'invalid_role',('change-role','resource.targetRole'):'invalid_role',('register-agent','resource.ownerTenant'):'registration_incomplete',('register-agent','resource.stopConditions'):'registration_incomplete',
 **{(G,f'resource.{k}'):'evaluation_missing' for k in ('evalPassed','evalForVersion','limitationsStated')},
 **{(b,f'resource.{k}'):'exception_incomplete' for b in ('grant-exception','request-exception') for k in ('reason','expiresAt')}}
NATURAL.update({'actor.onBehalfOf':'delegator_not_permitted','resource.classification':'classification_unknown','agent.riskTier':'risk_tier_not_permitted','resource.riskTier':'risk_tier_not_permitted','budget.remaining':'budget_exhausted'})
OWN.update({(A,'resource.proposer'):S,('register-agent','resource.owner'):'registration_incomplete',(M,'agent.models'):'model_not_granted',(T,'agent.tools'):'tool_not_granted',**{(b,'resource.owner'):'exception_incomplete' for b in ('grant-exception','request-exception')}})
ABSENT='<absent>'  # the check deletes the fact: the server forgot to supply it
EMPTY={'resource.id','resource.author','resource.requestedBy','resource.requester','resource.proposer'}
EXEMPT={'resource.type':'described by the action','approval.id':'a label','delegator.sessionExpiresAt':'approved work outlives a session','model.fallbackFrom':'empty means not a fallback'}
SWITCH_FREE=EMERGENCY-{'activate-policy'}|{'read-audit','read-document'}
for b,(p,v) in bases.items():
    for part,facts in v.items():
        for path in ([f'{part}.{k}' for k in facts] if isinstance(facts,dict) else [part]):
            if path in EXEMPT or path=='action': continue
            value=facts[path.split('.')[1]] if isinstance(facts,dict) else facts
            if value is None or path in ('agent.models','agent.tools') and (b,path) not in OWN: continue  # a grant matters only to the action that uses it
            if path in ('resource.previouslyActive',) or (b,path)==('stop-platform','resource.stoppedBy'): continue  # unknown means "no", which refuses a restore
            if (b in EMERGENCY and b!='activate-policy' and part=='policy') or (b in SWITCH_FREE and path=='environment.killSwitch'): reason,out='permitted','allow'
            else: reason,out=OWN.get((b,path)) or NATURAL.get(path) or 'facts_missing','deny'
            g(b,'PO-01',f'{path} is unknown',{path:None},reason,out)
            g(b,'PO-01',f'{path} is missing',{path:ABSENT},reason,out)
            if isinstance(value,str) and path in EMPTY and out=='deny': g(b,'PO-01',f'{path} is empty',{path:''},reason,out)
g('resume-platform','OP-01','admin resumes when nobody knows who stopped it',{'actor.id':'avery','actor.role':'admin','resource.stoppedBy':None},'permitted','allow')
# A whole group of facts is unknown or missing.
GROUP={'actor':'not_authenticated','resource':'not_found','environment':'facts_missing','agent':'facts_missing','delegator':'facts_missing','model':'facts_missing','budget':'facts_missing','tool':'facts_missing','policy':'policy_unavailable','approval':'approval_required'}
for b,(p,v) in bases.items():
    for part,reason in GROUP.items():
        if part not in v: continue
        for word,value in (('unknown',None),('missing',ABSENT)):
            if part=='policy' and b in EMERGENCY and b!=P: g(b,'PO-01',f'every {part} fact is {word}',{part:value},'permitted','allow')
            else: g(b,'PO-01',f'every {part} fact is {word}',{part:value},reason,'review' if part=='approval' else 'deny')
g(W,'AP-03','approval lasts just over 30 minutes',{'approval.expiresAt':1851},'approval_too_long'); g(W,'AP-03','approval lasts a year',{'approval.expiresAt':31536000},'approval_too_long')
g(W,'AP-03','approval lasts exactly 30 minutes',{'approval.expiresAt':1850},'permitted','allow')
g('resume-platform','OP-01','platform is not stopped',{'environment.killSwitch':False},'not_stopped')
g(M,'MO-01','model at a location nobody defined',{'model.location':'elsewhere'},'model_not_approved'); g(M,'MO-01','model at a partner',{'model.location':'partner'},'model_not_approved'); g(M,'MO-02','remaining budget is text',{'budget.remaining':'500'},'budget_exhausted')
g(M,'MO-03','fallback from a private model to another place',{'model.location':'hosted','model.fallbackFrom':'local'},'fallback_wider_than_original')
for b in ('grant-exception','request-exception'): g(b,'EX-01','owner is only spaces',{'resource.owner':'  '},'exception_incomplete')
for b in bases:
    if bases[b][1]['actor']['type']=='user' and b!='accept-invitation': g(b,'ID-05','membership status nobody defined',{'actor.membership':'paused'},'not_authenticated')
# Emergency actions skip the policy, never the basic checks.
for b in ('suspend-member','suspend-agent','stop-platform','resume-platform',P):
    back={'resource.previouslyActive':True} if b==P else {}
    for name,state in BROKEN:
        for label,patch,reason in [('session expired',{'actor.sessionExpiresAt':99},'not_authenticated'),('person suspended',{'actor.membership':'suspended'},'not_authenticated'),('caller is an agent',{'actor.type':'agent'},'role_not_permitted'),
            ('time unknown',{'environment.now':None},'facts_missing'),('time missing',{'environment.now':ABSENT},'facts_missing'),('record unknown',{'resource.id':None},'facts_missing'),('record missing',{'resource.id':ABSENT},'facts_missing'),
            ('no actor',{'actor':None},'not_authenticated'),('another organization',{'resource.tenant':H},'not_found')]: g(b,'PO-02' if b==P else 'OP-01',f'{label}, with {name}',{**state,**back,**patch},reason)
for name,state in BROKEN: g('resume-platform','OP-01',f'reviewer resumes when nobody knows who stopped it, with {name}',{**state,'resource.stoppedBy':None},'facts_missing')
g(P,'PO-02','old policy restored while stopped',{'environment.killSwitch':True,'resource.previouslyActive':True},'platform_stopped')
# 9. Two faults at once: the earlier rule gives the reason, so nothing leaks about records the caller cannot see.
for name,state in BROKEN: g(P,'PO-02',f'restored policy never passed its tests, with {name}',{**state,'resource.previouslyActive':True,'resource.fixturesPassed':False},'policy_not_ready')
g(M,'MO-02','request slightly above the budget',{'budget.requested':500.5},'budget_exhausted')
for b,ctl,label,patch,reason in [(R,'PO-01','unreadable policy and wrong role',{'policy.readable':False,'actor.role':'auditor'},'policy_invalid'),(R,'ID-05','suspended and another organization',{'actor.membership':'suspended','resource.tenant':H},'not_authenticated'),
    (D,'DA-02','not on the access list and unclassified',{'resource.audience':['reviewer'],'resource.classification':None},'not_found'),(W,'OP-02','run cancelled and no approval',{'cancelled':True,'approval':None},'run_cancelled'),
    (R,'ID-01','no session and another organization',{'actor.sessionExpiresAt':99,'resource.tenant':H},'not_authenticated'),(R,'ID-02','another organization and no policy',{'resource.tenant':H,'policy':None},'not_found'),
    (R,'PO-01','no policy and wrong role',{'policy':None,'actor.role':'auditor'},'policy_unavailable'),(R,'ID-03','wrong role while stopped',{'actor.role':'auditor','environment.killSwitch':True},'role_not_permitted'),
    (R,'OP-01','stopped and not approved',{'environment.killSwitch':True,'resource.status':'proposed'},'platform_stopped'),(W,'OP-01','stopped and approval used',{'environment.killSwitch':True,'approval.used':True},'platform_stopped'),
    (W,'AG-01','suspended agent and used approval',{'agent.status':'suspended','approval.used':True},'agent_not_active'),(W,'AP-04','approver left and approval used',{'approval.approverActive':False,'approval.used':True},'approval_revoked')]:
    g(b,ctl,label,patch,reason)
# 10. Every role that may act meets the same refusals, so no rule can be skipped for one of them.
for b,may in MAY.items():
    for role in may.split():
        if role==bases[b][1]['actor']['role']: continue
        for x in [x for x in C if x['base']==b and x['expect']['outcome']!='allow' and not any(k in ('actor','actor.role') for k in x['change'])]:
            if 'resource.audience' in x['change'] and role in (x['change']['resource.audience'] or []): continue
            if b=='resume-platform' and role=='admin' and x['expect']['reason']=='facts_missing' and 'resource.stoppedBy' in x['change']: continue  # only an admin may
            g(b,x['control'],f"{x['label']} ({role})",{**x['change'],'actor.role':role},x['expect']['reason'],x['expect']['outcome'])
d=lambda o:json.dumps(o,ensure_ascii=False)
note='Each case is its base request with only the listed changes applied. "today" marks cases that the foundation actions of decide() can express.'
lines=lambda o:",\n".join(f"    {d(k)}: {d(dict(point=p,request=v))}" for k,(p,v) in o.items())
(Path(__file__).parent/'decision-cases.json').write_text('{\n  "status": "specification",\n  "note": '+d(note)+',\n  "bases": {\n'+lines(bases)+'\n  },\n  "cases": [\n'+",\n".join("    "+d(x) for x in C)+'\n  ]\n}\n')
print(len(C),'cases')
