import mongoose from 'mongoose'

const requiredText = maxLength => ({
  type: String,
  required: true,
  trim: true,
  minlength: 1,
  maxlength: maxLength,
})

const homeSchema = new mongoose.Schema({
  heroEyebrow: requiredText(80),
  heroTitleMain: requiredText(60),
  heroTitleEmphasis: requiredText(60),
  heroCopy: requiredText(300),
  heroImageUrl: requiredText(2048),
  heroImageAlt: requiredText(250),
  heroCaption: requiredText(80),
  heroButtonLabel: requiredText(60),
  collectionsEyebrow: requiredText(80),
  collectionsTitleMain: requiredText(60),
  collectionsTitleEmphasis: requiredText(60),
  collectionsIntro: requiredText(300),
  collectionsLinkLabel: requiredText(60),
  featuredEyebrow: requiredText(80),
  featuredTitleMain: requiredText(60),
  featuredTitleEmphasis: requiredText(60),
  featuredLinkLabel: requiredText(60),
  categoryIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Category' }], default: null },
  featuredProductIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Product' }], default: null },
}, { _id: false })

const valueSchema = new mongoose.Schema({
  title: requiredText(80),
  description: requiredText(300),
}, { _id: false })

const aboutSchema = new mongoose.Schema({
  heroEyebrow: requiredText(80),
  heroTitleMain: requiredText(60),
  heroTitleEmphasis: requiredText(60),
  heroDescription: requiredText(300),
  heroImageUrl: requiredText(2048),
  heroImageAlt: requiredText(250),
  storyEyebrow: requiredText(80),
  storyTitleMain: requiredText(60),
  storyTitleEmphasis: requiredText(60),
  storyParagraphOne: requiredText(1000),
  storyParagraphTwo: requiredText(1000),
  storyImageUrl: requiredText(2048),
  storyImageAlt: requiredText(250),
  valuesEyebrow: requiredText(80),
  valuesTitleMain: requiredText(60),
  valuesTitleEmphasis: requiredText(60),
  values: { type: [valueSchema], required: true, validate: values => values.length === 3 },
  ctaEyebrow: requiredText(80),
  ctaTitleMain: requiredText(60),
  ctaTitleEmphasis: requiredText(60),
  ctaButtonLabel: requiredText(60),
}, { _id: false })

const contactSchema = new mongoose.Schema({
  eyebrow: requiredText(80),
  title: requiredText(100),
  intro: requiredText(300),
  emailLabel: requiredText(80),
  email: { ...requiredText(254), lowercase: true },
  phoneLabel: requiredText(80),
  phone: requiredText(30),
  addressLabel: requiredText(80),
  address: requiredText(200),
  socialLabel: requiredText(80),
  socialHandle: requiredText(80),
  socialUrl: requiredText(2048),
  formTitle: requiredText(100),
  formDescription: requiredText(300),
  nameLabel: requiredText(80),
  namePlaceholder: requiredText(120),
  emailFieldLabel: requiredText(80),
  emailPlaceholder: requiredText(120),
  topicLabel: requiredText(80),
  topicPlaceholder: requiredText(120),
  messageLabel: requiredText(80),
  messagePlaceholder: requiredText(200),
  submitLabel: requiredText(60),
  successTitle: requiredText(100),
  successDescription: requiredText(300),
  sendAnotherLabel: requiredText(60),
  topics: { type: [{ type: String, trim: true, minlength: 1, maxlength: 60 }], required: true },
}, { _id: false })

const websiteContentSchema = new mongoose.Schema({
  _id: { type: String, default: 'bagora' },
  home: { type: homeSchema, required: true },
  about: { type: aboutSchema, required: true },
  contact: { type: contactSchema, required: true },
}, { timestamps: true, versionKey: false })

export default mongoose.model('WebsiteContent', websiteContentSchema)
