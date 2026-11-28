import { body } from 'express-validator'
import { getWebsiteContent, updateWebsiteContent } from '../controllers/websiteContentController.js'
import { requireAdmin, requireAuth } from '../middleware/authMiddleware.js'
import asyncHandler from '../middleware/asyncHandler.js'
import validateRequest from '../middleware/validateRequest.js'

const text = (path, maxLength) => body(path)
  .isString().withMessage('Enter text for this field.')
  .bail().trim().isLength({ min: 1, max: maxLength }).withMessage(`Use between 1 and ${maxLength} characters.`)

const imageUrl = path => text(path, 2048)
  .bail().isURL({ protocols: ['http', 'https'], require_protocol: true }).withMessage('Use a valid HTTP(S) image URL.')

const siteTextValidators = [
  text('home.heroEyebrow', 80),
  text('home.heroTitleMain', 60),
  text('home.heroTitleEmphasis', 60),
  text('home.heroCopy', 300),
  imageUrl('home.heroImageUrl'),
  text('home.heroImageAlt', 250),
  text('home.heroCaption', 80),
  text('home.heroButtonLabel', 60),
  text('home.collectionsEyebrow', 80),
  text('home.collectionsTitleMain', 60),
  text('home.collectionsTitleEmphasis', 60),
  text('home.collectionsIntro', 300),
  text('home.collectionsLinkLabel', 60),
  text('home.featuredEyebrow', 80),
  text('home.featuredTitleMain', 60),
  text('home.featuredTitleEmphasis', 60),
  text('home.featuredLinkLabel', 60),
  body('home.categoryIds').isArray({ max: 30 }).withMessage('Choose up to 30 categories.')
    .bail().custom(ids => new Set(ids).size === ids.length).withMessage('Do not select a category more than once.'),
  body('home.categoryIds.*').isMongoId().withMessage('Choose valid categories.'),
  body('home.featuredProductIds').isArray({ max: 100 }).withMessage('Choose up to 100 featured products.')
    .bail().custom(ids => new Set(ids).size === ids.length).withMessage('Do not select a product more than once.'),
  body('home.featuredProductIds.*').isMongoId().withMessage('Choose valid products.'),
  text('about.heroEyebrow', 80),
  text('about.heroTitleMain', 60),
  text('about.heroTitleEmphasis', 60),
  text('about.heroDescription', 300),
  imageUrl('about.heroImageUrl'),
  text('about.heroImageAlt', 250),
  text('about.storyEyebrow', 80),
  text('about.storyTitleMain', 60),
  text('about.storyTitleEmphasis', 60),
  text('about.storyParagraphOne', 1000),
  text('about.storyParagraphTwo', 1000),
  imageUrl('about.storyImageUrl'),
  text('about.storyImageAlt', 250),
  text('about.valuesEyebrow', 80),
  text('about.valuesTitleMain', 60),
  text('about.valuesTitleEmphasis', 60),
  body('about.values').isArray({ min: 3, max: 3 }).withMessage('Provide exactly three values.'),
  text('about.values.*.title', 80),
  text('about.values.*.description', 300),
  text('about.ctaEyebrow', 80),
  text('about.ctaTitleMain', 60),
  text('about.ctaTitleEmphasis', 60),
  text('about.ctaButtonLabel', 60),
  text('contact.eyebrow', 80),
  text('contact.title', 100),
  text('contact.intro', 300),
  text('contact.emailLabel', 80),
  body('contact.email').isString().bail().trim().isEmail().withMessage('Enter a valid contact email address.'),
  text('contact.phoneLabel', 80),
  text('contact.phone', 30),
  text('contact.addressLabel', 80),
  text('contact.address', 200),
  text('contact.socialLabel', 80),
  text('contact.socialHandle', 80),
  body('contact.socialUrl').isString().bail().trim().isURL({ protocols: ['http', 'https'], require_protocol: true }).withMessage('Use a valid HTTP(S) social link.'),
  text('contact.formTitle', 100),
  text('contact.formDescription', 300),
  text('contact.nameLabel', 80),
  text('contact.namePlaceholder', 120),
  text('contact.emailFieldLabel', 80),
  text('contact.emailPlaceholder', 120),
  text('contact.topicLabel', 80),
  text('contact.topicPlaceholder', 120),
  text('contact.messageLabel', 80),
  text('contact.messagePlaceholder', 200),
  text('contact.submitLabel', 60),
  text('contact.successTitle', 100),
  text('contact.successDescription', 300),
  text('contact.sendAnotherLabel', 60),
  body('contact.topics').isArray({ min: 1, max: 10 }).withMessage('Provide between 1 and 10 message topics.'),
  body('contact.topics.*').isString().trim().isLength({ min: 1, max: 60 }).withMessage('Each message topic must contain 1 to 60 characters.'),
]

export function registerContentRoutes(router) {
  router.get('/', asyncHandler(getWebsiteContent))
  router.put('/',
    requireAuth,
    requireAdmin,
    ...siteTextValidators,
    validateRequest,
    asyncHandler(updateWebsiteContent),
  )
  return router
}
