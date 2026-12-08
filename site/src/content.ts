export const company = {
  name: 'SR Build Tech',
  location: 'Gorakhpur, Uttar Pradesh',
  email: 'hello@srbuildtech.com',
}

export const navigation = [
  { label: 'Home', path: '/' },
  { label: 'Services', path: '/services' },
  { label: 'Materials', path: '/products' },
  { label: 'About', path: '/about' },
  { label: 'Gallery', path: '/gallery' },
  { label: 'Contact', path: '/contact' },
]

export const services = [
  {
    slug: 'consultancy', title: 'Civil engineering consultancy', short: 'Engineering consultancy',
    summary: 'Make informed decisions about your plot, construction plan, and project priorities.',
    details: 'Share where you’re building, the current stage, and the decisions you need help with. We’ll discuss your requirements, what information is still needed, and what support fits your project.',
    preparation: 'Bring your plot dimensions, existing drawings if available, and a list of your main questions.',
  },
  {
    slug: 'layouts', title: '2D and 3D architectural layouts', short: '2D & 3D layouts',
    summary: 'Explore floor plans and visualise how your home could look and feel.',
    details: 'A 2D layout helps you think through room sizes and movement. A 3D view helps you visualise space, elevations, and finishes. We’ll agree on the drawings and views included in your design scope.',
    preparation: 'Share plot dimensions, the rooms you need, and any layouts or styles you like.',
  },
  {
    slug: 'site-visits', title: 'Site visits', short: 'Site visits',
    summary: 'Get practical guidance on the ground as your build takes shape.',
    details: 'Tell us what you would like reviewed, whether you’re preparing to build or already on site. We’ll discuss the scope and arrange a visit based on your location and stage of work.',
    preparation: 'Share your locality, the stage of construction, and what you want us to review.',
  },
  {
    slug: 'interiors', title: 'Interior design', short: 'Interior design',
    summary: 'Choose layouts, finishes, and fixtures that suit the way you live.',
    details: 'Discuss how you use each room and which elements matter most. We can help you coordinate interior layouts, surfaces, colours, and fixtures with your project requirements.',
    preparation: 'Bring room dimensions, photos if available, and examples of finishes you’re considering.',
  },
]

export const materials = [
  { slug: 'structural', name: 'Cement, sand & aggregates', description: 'Materials for concrete, masonry, and plastering. Bring the grade, aggregate size, or specification from your drawings or contractor.' },
  { slug: 'plumbing', name: 'Plumbing supplies', description: 'Pipes, fittings, and valves. Bring the pipe size, application, and details of any existing fittings you need to match.' },
  { slug: 'fixtures', name: 'Kitchen & bathroom fixtures', description: 'Compare taps, basins, and related fixtures in person. Bring measurements and any installation requirements.' },
  { slug: 'paint', name: 'Paint & finishing supplies', description: 'Primers, interior and exterior paints, and painting supplies. Bring an idea of the surface, area, and finish you want.' },
  { slug: 'electrical', name: 'Electrical hardware', description: 'Switches, sockets, conduits, and accessories. Bring the specifications agreed with your electrician.' },
]

export const gallery = [
  { src: '/media/home.webp', alt: 'Two-storey family home with a brick screen and planted front courtyard', title: 'A shaded family home', caption: 'Illustrative residential exterior' },
  { src: '/media/site.webp', alt: 'Two engineers reviewing a plan at a residential construction site', title: 'A conversation on site', caption: 'Illustrative site consultation' },
  { src: '/media/interior.webp', alt: 'Warm living room with wood accents and a view toward a shaded verandah', title: 'Interiors for everyday living', caption: 'Illustrative interior' },
  { src: '/media/showroom.webp', alt: 'Shelves of fittings and construction supplies in a building materials showroom', title: 'Materials on display', caption: 'Illustrative showroom' },
  { src: '/media/layout.webp', alt: 'Floor plan and an exterior rendering laid out on a drafting table', title: 'From a floor plan to a 3D view', caption: 'Illustrative architectural layout' },
]

export const galleryVideo = {
  src: '/media/sample-walkthrough.mp4',
  poster: '/media/showroom.webp',
  captions: '/media/sample-walkthrough.vtt',
  title: 'A look at the planning and materials journey',
  caption: 'Illustrative video montage',
}

export const enquiry = (topic: string) =>
  `mailto:${company.email}?subject=${encodeURIComponent('SR Build Tech enquiry — ' + topic)}`
