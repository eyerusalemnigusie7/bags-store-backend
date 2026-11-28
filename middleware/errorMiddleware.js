export default function errorMiddleware(error, request, response, next) {
  if (response.headersSent) return next(error)

  let status = error.status || 500
  let message = status >= 500 ? 'Something went wrong. Please try again.' : error.message
  if (error.code === 11000) {
    status = 409
    message = 'A record with that email or slug already exists.'
  } else if (error.name === 'ValidationError') {
    status = 400
    message = 'The submitted information is invalid.'
  } else if (error.name === 'CastError') {
    status = 400
    message = 'The requested identifier is invalid.'
  }

  if (status >= 500) console.error(error)
  return response.status(status).json({ message })
}
