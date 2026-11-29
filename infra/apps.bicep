// First provision only: a fresh deployment generates a new shared service secret.
param environmentGroup string
param environmentName string
param walletEnvironmentGroup string
param walletEnvironmentName string
param registryName string
param openaiName string
param pullIdentityName string
param inferenceIdentityName string
param placeholderTag string
@secure()
param serviceSecret string = '${newGuid()}${newGuid()}'
// Sign-in passcodes have no defaults: supply them at deployment time and never commit them.
@secure()
@minLength(12)
@maxLength(128)
param coordinatorPasscode string
@secure()
@minLength(12)
@maxLength(128)
param deskPasscode string
@secure()
@minLength(12)
@maxLength(128)
param merchantPasscode string
@secure()
@minLength(12)
@maxLength(128)
param govPasscode string

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: environmentName
  scope: resourceGroup(environmentGroup)
}
resource walletEnvironment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: walletEnvironmentName
  scope: resourceGroup(walletEnvironmentGroup)
}
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = { name: registryName }
resource openai 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = { name: openaiName }
resource pullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: pullIdentityName }
resource inferenceIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: inferenceIdentityName }

var services = ['app', 'pass', 'pay']
var passcodeSecrets = {
  app: [{ name: 'coordinator-passcode', value: coordinatorPasscode }]
  pass: [{ name: 'desk-passcode', value: deskPasscode }]
  pay: [{ name: 'merchant-passcode', value: merchantPasscode }, { name: 'gov-passcode', value: govPasscode }]
}
var passcodeEnv = {
  app: [{ name: 'COORDINATOR_PASSCODE', secretRef: 'coordinator-passcode' }]
  pass: [{ name: 'DESK_PASSCODE', secretRef: 'desk-passcode' }]
  pay: [{ name: 'MERCHANT_PASSCODE', secretRef: 'merchant-passcode' }, { name: 'GOV_PASSCODE', secretRef: 'gov-passcode' }]
}
var domain = environment.properties.defaultDomain
var urls = [
  { name: 'APP_URL', value: 'https://lantern-app.${domain}' }
  { name: 'PASS_URL', value: 'https://lantern-pass.${walletEnvironment.properties.defaultDomain}' }
  { name: 'PAY_URL', value: 'https://lantern-pay.${domain}' }
]
resource apps 'Microsoft.App/containerApps@2024-03-01' = [for (service, i) in services: {
  name: 'lantern-${service}'
  location: resourceGroup().location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: union({ '${pullIdentity.id}': {} }, service == 'app' ? { '${inferenceIdentity.id}': {} } : {})
  }
  properties: {
    managedEnvironmentId: service == 'pass' ? walletEnvironment.id : environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: true, targetPort: 4001 + i, allowInsecure: false, transport: 'auto' }
      registries: [{ server: registry.properties.loginServer, identity: pullIdentity.id }]
      secrets: concat([{ name: 'service-secret', value: serviceSecret }], passcodeSecrets[service])
    }
    template: {
      scale: { minReplicas: service == 'app' ? 0 : 1, maxReplicas: 1 }
      containers: [{
        name: 'lantern-${service}'
        image: '${registry.properties.loginServer}/lantern/placeholder:${placeholderTag}'
        resources: { cpu: json('0.25'), memory: '0.5Gi' }
        env: concat(urls, [
          { name: 'PORT', value: string(4001 + i) }
          { name: 'NODE_ENV', value: 'production' }
          { name: 'SERVICE_NAME', value: 'lantern-${service}' }
          { name: 'SERVICE_SECRET', secretRef: 'service-secret' }
        ], passcodeEnv[service], service == 'app' ? [
          { name: 'AZURE_OPENAI_ENDPOINT', value: openai.properties.endpoint }
          { name: 'AZURE_OPENAI_DEPLOYMENT', value: 'lantern-chat' }
          { name: 'AZURE_CLIENT_ID', value: inferenceIdentity.properties.clientId }
        ] : [])
      }]
    }
  }
}]
