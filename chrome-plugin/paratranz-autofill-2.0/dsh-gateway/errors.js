export class GatewayError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message)
    this.name = 'GatewayError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export function errorPayload(error) {
  if (error instanceof GatewayError) {
    return {
      status: error.status,
      body: {
        ok: false,
        error: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    }
  }
  return {
    status: 500,
    body: {
      ok: false,
      error: 'gateway_internal_error',
      message: 'DSH 校对网关内部错误',
    },
  }
}
