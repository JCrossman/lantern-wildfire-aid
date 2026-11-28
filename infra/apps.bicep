// First provision only: a fresh deployment generates a new shared service secret.
param environmentGroup string
param environmentName string
param registryName string
param openaiName string
param pullIdentityName string
param placeholderTag string
@secure()
param serviceSecret string = '${newGuid()}${newGuid()}'

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: environmentName
  scope: resourceGroup(environmentGroup)
}
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = { name: registryName }
resource openai 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = { name: openaiName }
resource pullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = { name: pullIdentityName }

var services = ['app', 'pass', 'pay']
var domain = environment.properties.defaultDomain
var urls = [
  { name: 'APP_URL', value: 'https://lantern-app.${domain}' }
  { name: 'PASS_URL', value: 'https://lantern-pass.${domain}' }
  { name: 'PAY_URL', value: 'https://lantern-pay.${domain}' }
]
resource apps 'Microsoft.App/containerApps@2024-03-01' = [for (service, i) in services: {
  name: 'lantern-${service}'
  location: resourceGroup().location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${pullIdentity.id}': {} }
  }
  properties: {
    managedEnvironmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: true, targetPort: 4001 + i, allowInsecure: false, transport: 'auto' }
      registries: [{ server: registry.properties.loginServer, identity: pullIdentity.id }]
      secrets: concat([{ name: 'service-secret', value: serviceSecret }], service == 'app' ? [
        { name: 'openai-key', value: openai.listKeys().key1 }
      ] : [])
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
        ], service == 'app' ? [
          { name: 'AZURE_OPENAI_ENDPOINT', value: openai.properties.endpoint }
          { name: 'AZURE_OPENAI_DEPLOYMENT', value: 'lantern-chat' }
          { name: 'AZURE_OPENAI_API_KEY', secretRef: 'openai-key' }
        ] : [])
      }]
    }
  }
}]
