/**
 * Starts the report job. The job is a Lambda function invoked asynchronously: it
 * returns immediately, and the job reports back by completing the callback. A
 * production job that runs for an hour would be a container task started here
 * instead. The callback protocol is the same.
 */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'

const lambdaClient = new LambdaClient({})

export interface ReportJobRequest {
  callbackId: string
  purchase: { category: string; valueUsd: number }
  durationSeconds: number
  heartbeatIntervalSeconds: number
  simulate?: 'fail' | 'die'
  traceparent?: string
}

export async function startReportJob(functionName: string, request: ReportJobRequest): Promise<void> {
  const response = await lambdaClient.send(new InvokeCommand({
    FunctionName: functionName,
    InvocationType: 'Event',
    Payload: Buffer.from(JSON.stringify(request)),
  }))
  if (response.StatusCode !== 202) {
    throw new Error(`Starting the report job returned status ${response.StatusCode}`)
  }
}
