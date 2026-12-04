param serverName string = 'pg-lantern-9bd21'
param location string = 'canadacentral'

@description('First scheduled run in UTC (ISO 8601 ending in Z). Choose a future 07:15 UTC.')
param firstRunUtc string

resource server 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: serverName
}

var serverUri = uri(environment().resourceManager, server.id)
var apiVersion = '2024-08-01'
var authentication = {
  type: 'ManagedServiceIdentity'
  audience: environment().resourceManager
}

resource starterRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, server.id, 'lantern-database-start')
  properties: {
    roleName: 'Lantern database start (${uniqueString(server.id)})'
    description: 'Read server state and start the Lantern database; no stop, write, delete or database data access.'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [{
      actions: [
        'Microsoft.DBforPostgreSQL/flexibleServers/read'
        'Microsoft.DBforPostgreSQL/flexibleServers/start/action'
      ]
      notActions: []
      dataActions: []
      notDataActions: []
    }]
  }
}

resource starter 'Microsoft.Logic/workflows@2019-05-01' = {
  name: 'lantern-database-daily-start'
  location: location
  identity: { type: 'SystemAssigned' }
  properties: {
    state: 'Enabled'
    definition: {
      '$schema': 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#'
      contentVersion: '1.0.0.0'
      triggers: {
        Daily_0715_UTC: {
          type: 'Recurrence'
          recurrence: {
            frequency: 'Day'
            interval: 1
            startTime: firstRunUtc
            schedule: { hours: [7], minutes: [15] }
          }
          runtimeConfiguration: { concurrency: { runs: 1 } }
        }
      }
      actions: {
        Wait_until_ready: {
          type: 'Until'
          expression: '@equals(body(\'Read_server\')?[\'properties\']?[\'state\'], \'Ready\')'
          limit: { count: 30, timeout: 'PT30M' }
          actions: {
            Read_server: {
              type: 'Http'
              inputs: {
                method: 'GET'
                uri: '${serverUri}?api-version=${apiVersion}'
                authentication: authentication
              }
              runAfter: {}
            }
            Start_if_stopped: {
              type: 'If'
              expression: '@equals(body(\'Read_server\')?[\'properties\']?[\'state\'], \'Stopped\')'
              actions: {
                Start_server: {
                  type: 'Http'
                  // Poll the server itself, not the subscription-level async-operation URL.
                  operationOptions: 'DisableAsyncPattern'
                  inputs: {
                    method: 'POST'
                    uri: '${serverUri}/start?api-version=${apiVersion}'
                    authentication: authentication
                    retryPolicy: { type: 'none' }
                  }
                  runAfter: {}
                }
              }
              else: { actions: {} }
              runAfter: { Read_server: ['Succeeded'] }
            }
            Wait_if_not_ready: {
              type: 'If'
              expression: '@not(equals(body(\'Read_server\')?[\'properties\']?[\'state\'], \'Ready\'))'
              actions: {
                Wait_one_minute: {
                  type: 'Wait'
                  inputs: { interval: { count: 1, unit: 'Minute' } }
                  runAfter: {}
                }
              }
              else: { actions: {} }
              runAfter: { Start_if_stopped: ['Succeeded'] }
            }
          }
          runAfter: {}
        }
        Verify_ready: {
          type: 'If'
          expression: '@equals(body(\'Read_server\')?[\'properties\']?[\'state\'], \'Ready\')'
          actions: {}
          else: {
            actions: {
              Report_not_ready: {
                type: 'Terminate'
                inputs: {
                  runStatus: 'Failed'
                  runError: {
                    code: 'DatabaseNotReady'
                    message: 'Lantern database did not reach Ready within the startup window. Inspect the server and this run; no stop or reset was attempted.'
                  }
                }
                runAfter: {}
              }
            }
          }
          runAfter: { Wait_until_ready: ['Succeeded'] }
        }
      }
      outputs: {}
    }
  }
}

resource starterAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(server.id, starter.id, starterRole.id)
  scope: server
  properties: {
    principalId: starter.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: starterRole.id
  }
}

output workflowId string = starter.id
output databaseId string = server.id
output principalId string = starter.identity.principalId
