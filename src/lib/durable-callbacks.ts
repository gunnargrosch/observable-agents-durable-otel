/**
 * Completing, failing and heartbeating a durable callback from outside the
 * execution. A worker (step 08's report job) uses these to report back to the
 * coordinator that is suspended in waitForCallback.
 */
import {
  CallbackTimeoutException,
  LambdaClient,
  ResourceNotFoundException,
  SendDurableExecutionCallbackFailureCommand,
  SendDurableExecutionCallbackHeartbeatCommand,
  SendDurableExecutionCallbackSuccessCommand,
} from '@aws-sdk/client-lambda'

const lambdaClient = new LambdaClient({})

export type CallbackOutcome = 'completed' | 'already-closed'

/** A callback that already completed or timed out can't be completed again. Callers treat that as done. */
function isClosedCallbackError(error: unknown): boolean {
  return error instanceof CallbackTimeoutException || error instanceof ResourceNotFoundException
}

export async function completeCallback(callbackId: string, payload: unknown): Promise<CallbackOutcome> {
  try {
    await lambdaClient.send(new SendDurableExecutionCallbackSuccessCommand({
      CallbackId: callbackId,
      Result: Buffer.from(JSON.stringify(payload)),
    }))
    return 'completed'
  } catch (error) {
    if (isClosedCallbackError(error)) return 'already-closed'
    throw error
  }
}

export async function failCallback(callbackId: string, errorType: string, errorMessage: string): Promise<CallbackOutcome> {
  try {
    await lambdaClient.send(new SendDurableExecutionCallbackFailureCommand({
      CallbackId: callbackId,
      Error: { ErrorType: errorType, ErrorMessage: errorMessage.slice(0, 1000) },
    }))
    return 'completed'
  } catch (error) {
    if (isClosedCallbackError(error)) return 'already-closed'
    throw error
  }
}

export async function heartbeatCallback(callbackId: string): Promise<CallbackOutcome> {
  try {
    await lambdaClient.send(new SendDurableExecutionCallbackHeartbeatCommand({ CallbackId: callbackId }))
    return 'completed'
  } catch (error) {
    if (isClosedCallbackError(error)) return 'already-closed'
    throw error
  }
}
